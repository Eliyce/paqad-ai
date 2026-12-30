import { resolve } from 'node:path';

import { Command } from 'commander';

import { collectModuleDecisions } from '@/dashboard/collectors/module-decisions.js';
import { collectModuleHealth } from '@/dashboard/collectors/module-health.js';
import { renderMarkdown } from '@/dashboard/markdown.js';
import { buildReport } from '@/dashboard/report.js';
import { moneyText } from '@/cost/prices.js';
import { NO_VERDICT_RECORD, type HudVerdictReading } from '@/hud/receipt-file.js';
import { readFreshHudVerdict } from '@/hud/verdict-refresh.js';

export { NO_VERDICT_RECORD };
import { buildHudSnapshot, hudSessionId, type HudSnapshot } from '@/hud/snapshot.js';
import { readDriftReport, driftReportHasFindings } from '@/module-map/reconciler.js';
import {
  readUsageStopFile,
  usageStopMayShow,
  usageStopSentence,
} from '@/stage-evidence/usage-stop.js';

interface StatusCommandOptions {
  format: string;
  projectRoot: string;
  failOnDrift: boolean;
  hud: boolean;
  verdict: boolean;
  session?: string;
}

export function renderVerdictText(reading: HudVerdictReading): string {
  if (reading.status !== 'found') return `${NO_VERDICT_RECORD}: ${reading.why}`;
  const { record } = reading;
  const lines = [record.word];
  for (const reason of record.reasons ?? []) lines.push(`- ${reason}`);
  for (const gap of record.record_gaps ?? []) lines.push(`- record gap: ${gap}`);
  return lines.join('\n');
}

function sessionHint(options: StatusCommandOptions): string | null {
  return options.session ?? process.env.SE_SESSION ?? process.env.CLAUDE_SESSION_ID ?? null;
}

export function renderHudText(snapshot: HudSnapshot): string {
  if (snapshot.onboarding) return renderOnboardingText(snapshot.onboarding);
  const stopped = snapshot.usage_stop ?? snapshot.interrupt;
  const stopNote = stopped && snapshot.headline.note ? ` ${snapshot.headline.note}` : '';
  const lines = [`paqad · ${snapshot.headline.text}${stopNote}`];
  if (snapshot.change) {
    const lane = snapshot.lane ? ` · ${snapshot.lane} lane` : '';
    lines.push(`change: ${snapshot.change.title ?? snapshot.change.dir}${lane}`);
  }
  for (const stage of snapshot.stages) {
    lines.push(`- ${stage.stage}: ${stage.state}`);
  }
  for (const flag of snapshot.flags) lines.push(`flag: ${flag.text}`);
  if (snapshot.cost) lines.push(`cost: ${hudCostText(snapshot.cost)}`);
  if (snapshot.decisions.pending.length > 0) {
    lines.push(`decisions waiting: ${snapshot.decisions.pending.length}`);
  }
  if (snapshot.review) lines.push(...renderReviewLines(snapshot.review));
  return lines.join('\n');
}

export function renderReviewLines(review: NonNullable<HudSnapshot['review']>): string[] {
  const lines = [`${review.word}: ${review.headline.text}`];
  if (review.leads_note) lines.push(review.leads_note);
  for (const gap of review.gaps) lines.push(`gap: ${gap.stage} · ${gap.say}`);
  return lines;
}

function renderOnboardingText(onboarding: NonNullable<HudSnapshot['onboarding']>): string {
  const lines = [`paqad · Onboarding · ${onboarding.headline}`];
  for (const stage of onboarding.stages) lines.push(`${stage.mark} ${stage.label}`);
  lines.push(onboarding.alt);
  return lines.join('\n');
}

function hudCostText(cost: NonNullable<HudSnapshot['cost']>): string {
  const tokens = `${cost.tokens.total.toLocaleString('en-US')} tokens`;
  const money = cost.usd === null ? null : moneyText(cost.usd, cost.price_table_date);
  const unpriced =
    cost.unpriced_models.length > 0 ? `no price for ${cost.unpriced_models.join(', ')}` : null;
  return [tokens, money, unpriced].filter(Boolean).join('; ');
}

export interface DriftSignals {
  mmFindings: number;
  staleModules: string[];
  expiredDecisions: string[];
  mmDocMissing: number;
  blocked: string | null;
}

export function collectDriftSignals(projectRoot: string): DriftSignals {
  const drift = readDriftReport(projectRoot);
  const docMissing = drift?.findings.filter((f) => f.code === 'MM-DOC-MISSING').length ?? 0;
  const mmFindings = driftReportHasFindings(drift) ? (drift?.findings.length ?? 0) : 0;
  const { staleModules } = collectModuleHealth(projectRoot);
  const { expiredIds } = collectModuleDecisions(projectRoot);
  return {
    mmFindings,
    staleModules,
    expiredDecisions: expiredIds,
    mmDocMissing: docMissing,
    blocked: drift?.blocked ?? null,
  };
}

export function driftSignalsTrip(signals: DriftSignals): boolean {
  return (
    signals.mmFindings > 0 ||
    signals.staleModules.length > 0 ||
    signals.expiredDecisions.length > 0 ||
    signals.mmDocMissing > 0 ||
    signals.blocked !== null
  );
}

export function createStatusCommand(): Command {
  return new Command('status')
    .description('Print a one-shot dashboard report (Markdown or JSON)')
    .option('--format <fmt>', 'Output format: markdown | json', 'markdown')
    .option('--project-root <path>', 'Project root', process.cwd())
    .option(
      '--hud',
      'Print the paqad HUD snapshot for this session instead of the dashboard report',
      false,
    )
    .option(
      '--verdict',
      "Print the verdict word and its reasons from this session's HUD verdict record",
      false,
    )
    .option(
      '--session <id>',
      'Session id for --hud or --verdict (defaults to SE_SESSION / CLAUDE_SESSION_ID, then the shared ledger-session cache)',
    )
    .option(
      '--fail-on-drift',
      'Exit non-zero when module-map drift, stale module-health, expired MD-XXXX decisions, or MM-DOC-MISSING findings are present',
      false,
    )
    .action(async (options: StatusCommandOptions) => {
      const projectRoot = resolve(options.projectRoot);
      const fmt = options.format.toLowerCase();
      if (fmt !== 'markdown' && fmt !== 'json') {
        process.stderr.write(
          `error: invalid --format value '${options.format}' (expected markdown or json)\n`,
        );
        process.exitCode = 2;
        return;
      }
      if (options.verdict) {
        const reading = await readFreshHudVerdict(
          projectRoot,
          hudSessionId(projectRoot, sessionHint(options)),
        );
        const out =
          fmt === 'json'
            ? JSON.stringify(
                reading.status === 'found'
                  ? {
                      status: 'found',
                      path: reading.path,
                      word: reading.record.word,
                      kind: reading.record.kind,
                      reasons: reading.record.reasons ?? [],
                      record_gaps: reading.record.record_gaps ?? [],
                      change: reading.record.change,
                      written_at: reading.record.written_at,
                    }
                  : reading,
                null,
                2,
              )
            : renderVerdictText(reading);
        process.stdout.write(`${out}\n`);
        if (reading.status !== 'found') process.exitCode = 1;
        return;
      }
      if (options.hud) {
        const snapshot = buildHudSnapshot(projectRoot, sessionHint(options));
        const out = fmt === 'json' ? JSON.stringify(snapshot, null, 2) : renderHudText(snapshot);
        process.stdout.write(`${out}\n`);
        return;
      }
      const session = hudSessionId(projectRoot, sessionHint(options));
      const stop = readUsageStopFile(projectRoot, session).stop;
      if (stop && fmt === 'markdown' && usageStopMayShow(projectRoot, session, stop)) {
        process.stdout.write(`paqad · ${usageStopSentence(stop, new Date())}\n\n`);
      }
      const report = buildReport(projectRoot);
      const output = fmt === 'json' ? JSON.stringify(report, null, 2) : renderMarkdown(report);
      process.stdout.write(`${output}\n`);

      if (options.failOnDrift) {
        const signals = collectDriftSignals(projectRoot);
        if (driftSignalsTrip(signals)) {
          const reasons: string[] = [];
          if (signals.blocked !== null) reasons.push(`reconciler blocked: ${signals.blocked}`);
          if (signals.mmFindings > 0) reasons.push(`${signals.mmFindings} MM-* finding(s)`);
          if (signals.mmDocMissing > 0) reasons.push(`${signals.mmDocMissing} MM-DOC-MISSING`);
          if (signals.staleModules.length > 0) {
            reasons.push(`${signals.staleModules.length} stale module(s)`);
          }
          if (signals.expiredDecisions.length > 0) {
            reasons.push(`${signals.expiredDecisions.length} expired decision(s)`);
          }
          process.stderr.write(`status: --fail-on-drift tripped — ${reasons.join('; ')}\n`);
          process.exitCode = 3;
        }
      }
    });
}
