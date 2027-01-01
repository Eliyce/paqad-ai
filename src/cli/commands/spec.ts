import { readFileSync, rmSync } from 'node:fs';
import { basename } from 'node:path';

import { Command } from 'commander';

import { checkRecipe } from '@/stage-isolation/recipe-check.js';
import { reviewSpecification } from '@/compliance/spec-review.js';
import { sha256Hex } from '@/compliance/markdown.js';
import { buildFeatureSpec } from '@/spec/feature-spec-builder.js';
import { evaluateSpecFreeze, freezeSpec } from '@/spec/spec-freeze.js';
import { recoverAnswers } from '@/spec/answer-lines.js';
import { readChoiceFacts } from '@/spec/choice-facts.js';
import { readSearchFacts } from '@/spec/search-facts.js';
import { assertNotChoiceFinder } from '@/decisions/rating-agents.js';
import { autoAppliesToChange } from '@/decisions/scoring/auto.js';
import { AI_SIGNER, writeAiSignoff } from '@/decisions/scoring/signoff.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import { freezeNudge } from '@/hld/applies.js';
import {
  NoActiveFeatureError,
  readFeaturePlan,
  writeFeatureSpecification,
} from '@/feature-evidence/artifacts.js';
import { loadChangeEvidence } from '@/pipeline/change-evidence.js';
import { visualAcRequiredFiles } from '@/visual-evidence/readiness.js';
import { classifyBundlePath } from '@/feature-evidence/bundle-integrity.js';
import { currentFeature } from '@/feature-evidence/stage-ledger.js';
import { readChangeConstants } from '@/feature-evidence/feature-record.js';
import { laneRunsSpecPipeline } from '@/feature-evidence/manifest.js';
import { normalizeArtifactPath } from '@/stage-evidence/artifact-path.js';
import { resolveSessionId } from '@/rag-ledger/session.js';
import type { FeatureSpec } from '@/core/types/feature-spec.js';
import type { FreezeSpecInput, SpecFreezeChecks } from '@/spec/spec-freeze.js';
import { readPipelineConfig } from '@/spec-pipeline/config.js';
import {
  clearFrozenRun,
  readFreezeSections,
  readRequest,
  savedRequest,
  readStagedText,
} from '@/spec-pipeline/run-store.js';

import { choiceLines } from '@/spec/choice-lines.js';

import { createSpecChoicesCommand } from './spec-choices.js';
import { createSpecPipelineCommand } from './spec-pipeline.js';
import { currentDisplayName } from '@/bundle/current.js';

const UNATTRIBUTED = 'unattributed';

export function createSpecCommand(): Command {
  const command = new Command('spec').description(
    'Work with feature specifications (freeze the spec before code)',
  );

  command
    .command('freeze')
    .description('Freeze and sign off a feature spec, writing the frozen sidecar')
    .argument('<spec-file>', 'Path to the human-readable spec markdown')
    .option('--project-root <path>', 'Project root', process.cwd())
    .option(
      '--signed-off-by <name>',
      'Who is signing off the freeze (recorded in the frozen sidecar)',
      UNATTRIBUTED,
    )
    .option(
      '--spec-id <id>',
      'Spec id for the sidecar filename (defaults to the spec file basename without extension)',
    )
    .option(
      '--confirm-invariants',
      'Confirm every invariant as part of this sign-off (the human freeze act)',
      false,
    )
    .option('--session <id>', 'Session id whose active feature receives specification.json')
    .option('--keep-input', 'Keep the transient spec markdown instead of deleting it', false)
    .option(
      '--from-pipeline',
      'Freeze a spec the spec pipeline crafted, merging its run into the record',
      false,
    )
    .option('--manual', 'Freeze a hand-written spec under strict adoption (needs --reason)', false)
    .option('--reason <why>', 'Why the spec was frozen without the pipeline (recorded)')
    .action(
      async (
        specFile: string,
        options: {
          projectRoot: string;
          signedOffBy: string;
          specId?: string;
          confirmInvariants: boolean;
          session?: string;
          keepInput?: boolean;
          fromPipeline?: boolean;
          manual?: boolean;
          reason?: string;
        },
      ) => {
        try {
          assertNotChoiceFinder(options.projectRoot, 'freeze the spec');
          recoverAnswers(options.projectRoot);
        } catch (error) {
          console.error((error as Error).message);
          process.exitCode = 1;
          return;
        }

        let relSpec: string;
        try {
          relSpec = normalizeArtifactPath(options.projectRoot, specFile);
        } catch {
          console.error(
            `**▸ ${currentDisplayName()}** · a spec has to live inside the project so its record stays ` +
              `portable, and ${specFile} resolves outside it. Author it in the repo and ` +
              `freeze it from there.`,
          );
          process.exitCode = 1;
          return;
        }

        if (classifyBundlePath(relSpec) !== null) {
          console.error(
            `**▸ ${currentDisplayName()}** · a feature bundle holds only its rigid artifacts, so a spec can't ` +
              `live at ${relSpec}. Author it outside \`.paqad/ledger/feature-evidence/\` — ` +
              `the freeze writes specification.json into the bundle for you.`,
          );
          process.exitCode = 1;
          return;
        }

        let markdown: string;
        try {
          markdown = readFileSync(specFile, 'utf8');
        } catch {
          console.error(`could not read spec file "${specFile}"`);
          process.exitCode = 1;
          return;
        }

        const specId = options.specId ?? basename(specFile).replace(/\.[^.]+$/, '');
        const built = buildFeatureSpec({
          spec_id: specId,
          spec_file: relSpec,
          spec_markdown: markdown,
        });

        const spec: FeatureSpec = options.confirmInvariants
          ? { ...built, invariants: built.invariants.map((inv) => ({ ...inv, confirmed: true })) }
          : built;

        const freezeSession = resolveSessionId(
          options.projectRoot,
          options.session ?? process.env.SE_SESSION ?? process.env.CLAUDE_SESSION_ID ?? null,
        );
        const freezeFeature = currentFeature(options.projectRoot, freezeSession);
        const recipeCheck = checkRecipe({
          projectRoot: options.projectRoot,
          sessionId: freezeSession,
          stage: 'specification',
          args: [specFile],
        });
        for (const line of recipeCheck.lines) console.error(line);
        if (recipeCheck.verdict === 'refuse') {
          process.exitCode = 1;
          return;
        }
        const pipelineConfig = readPipelineConfig(options.projectRoot);
        const freezeLaneRunsPipeline = laneRunsSpecPipeline(
          freezeFeature ? readChangeConstants(options.projectRoot, freezeFeature).lane : null,
        );
        let sections: FreezeSpecInput['sections'];
        let frozenWithoutPipeline = false;
        if (pipelineConfig.enabled && !freezeLaneRunsPipeline) {
          sections = { pipeline: { produced: false, skipped: 'fast-lane' } };
        } else if (pipelineConfig.enabled) {
          if (options.fromPipeline) {
            const dirName = freezeFeature;
            if (!dirName) {
              console.error('no active feature — run `paqad-ai stage start planning` first');
              process.exitCode = 1;
              return;
            }
            const runSections = readFreezeSections(options.projectRoot, dirName);
            if (!runSections) {
              console.error('run `paqad-ai spec pipeline finish` first');
              process.exitCode = 1;
              return;
            }
            const runSpec = readStagedText(options.projectRoot, dirName, 'craft');
            if (runSpec === null || sha256Hex(runSpec) !== built.spec_hash) {
              console.error('the spec you are freezing is not the one the pipeline crafted');
              process.exitCode = 1;
              return;
            }
            sections = runSections;
          } else if (options.manual) {
            if (!options.reason) {
              console.error('--manual needs --reason "<why>" (recorded on the frozen spec)');
              process.exitCode = 1;
              return;
            }
            sections = { pipeline: { produced: false, manual_reason: options.reason } };
          } else if (pipelineConfig.adoption === 'strict') {
            console.error(
              'this project requires the spec pipeline (spec_pipeline_adoption=strict); run it, or freeze with --manual --reason "<why>"',
            );
            process.exitCode = 1;
            return;
          } else {
            sections = { pipeline: { produced: false } };
            frozenWithoutPipeline = true;
          }
        }

        const specReview = reviewSpecification({
          spec_file: relSpec,
          spec_markdown: markdown,
        });

        const planFiles = freezeFeature
          ? (readFeaturePlan(options.projectRoot, freezeFeature)?.steps ?? []).flatMap(
              (step) => step.files ?? [],
            )
          : [];
        const visualFiles = visualAcRequiredFiles(options.projectRoot, [
          ...planFiles,
          ...(await loadChangeEvidence(options.projectRoot)).files,
        ]);
        const checks: SpecFreezeChecks = {
          choices: readChoiceFacts(
            options.projectRoot,
            freezeFeature,
            spec.choices!,
            readSearchFacts({
              projectRoot: options.projectRoot,
              dirName: freezeFeature,
              spec,
              markdown,
              request:
                freezeFeature && savedRequest(options.projectRoot, freezeFeature) !== null
                  ? readRequest(options.projectRoot, freezeFeature)
                  : null,
              signedBy: options.signedOffBy === UNATTRIBUTED ? null : options.signedOffBy,
            }),
          ),
          ...(visualFiles.length > 0 ? { requireVisualAc: { files: visualFiles } } : {}),
        };
        const evaluation = evaluateSpecFreeze(spec, specReview, checks);
        if (!evaluation.can_freeze) {
          console.error(
            `**▸ ${currentDisplayName()}** · can't freeze this spec yet — ${evaluation.blockers.length} ` +
              `blocker${evaluation.blockers.length === 1 ? '' : 's'} to resolve:`,
          );
          for (const blocker of evaluation.blockers) {
            console.error(`  🔴 ${blocker}`);
          }
          process.exitCode = 1;
          return;
        }

        const changeKey = freezeFeature ? featureChangeKey(freezeFeature) : null;
        const aiSigns =
          changeKey !== null &&
          options.signedOffBy === UNATTRIBUTED &&
          autoAppliesToChange(options.projectRoot, changeKey);
        const frozen = freezeSpec(spec, {
          signed_off_by: aiSigns ? AI_SIGNER : options.signedOffBy,
          frozen_at: new Date().toISOString(),
          spec_review: specReview,
          checks,
          ...(sections ? { sections } : {}),
        });

        if (frozenWithoutPipeline) {
          console.log(
            `**▸ ${currentDisplayName()}** · frozen without the pipeline; the record says so`,
          );
        }

        let bundlePath: string | null = null;
        let bundleDir: string | null = null;
        const sessionId = resolveSessionId(
          options.projectRoot,
          options.session ?? process.env.SE_SESSION ?? process.env.CLAUDE_SESSION_ID ?? null,
        );
        try {
          const written = writeFeatureSpecification(
            options.projectRoot,
            sessionId,
            frozen,
            markdown,
          );
          bundlePath = written.path;
          bundleDir = written.dirName;
        } catch (error) {
          if (!(error instanceof NoActiveFeatureError)) {
            throw error;
          }
        }

        if (!options.keepInput && bundlePath !== null) {
          try {
            rmSync(specFile, { force: true });
          } catch {}
        }

        if (bundleDir !== null) {
          clearFrozenRun(options.projectRoot, bundleDir, options.keepInput ? [relSpec] : []);
        }

        if (aiSigns && changeKey !== null) {
          const signoff = writeAiSignoff(options.projectRoot, {
            change: changeKey,
            specId,
            invariants: frozen.invariants,
            choices: choiceLines(frozen.choices, { local: false }),
          });
          console.log(
            `**▸ ${currentDisplayName()}** · signed as ${AI_SIGNER}; the decision file ${signoff.id} lists every invariant`,
          );
        }
        recipeCheck.record();
        console.log(
          `**▸ ${currentDisplayName()}** · spec ${specId} frozen and signed off — sign-off recorded`,
        );
        for (const line of choiceLines(frozen.choices, { local: true })) console.log(`  ${line}`);
        const nudge =
          bundleDir === null ? null : freezeNudge(options.projectRoot, sessionId, bundleDir);
        if (nudge !== null) console.log(nudge);
        console.log(
          JSON.stringify({
            frozen: true,
            spec_id: specId,
            spec_hash: frozen.spec_hash,
            specification: bundlePath,
          }),
        );
      },
    );

  command.addCommand(createSpecPipelineCommand());
  command.addCommand(createSpecChoicesCommand());

  return command;
}
