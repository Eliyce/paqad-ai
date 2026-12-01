import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { Command } from 'commander';

import { exportFeatureBundle, pruneFeatureBundles } from '@/feature-evidence/export.js';
import { titleActiveFeature } from '@/feature-evidence/rename.js';
import { resolveReportFeatureRef, writeFeatureReport } from '@/feature-evidence/report-writer.js';
import { currentFeature, resolveFeatureRef } from '@/feature-evidence/stage-ledger.js';
import { resolveSessionId } from '@/rag-ledger/session.js';
import { currentDisplayName } from '@/bundle/current.js';

export function createFeatureCommand(): Command {
  const command = new Command('feature').description(
    'Export or prune per-feature evidence bundles',
  );

  command
    .command('export')
    .description('Export one feature bundle as a self-contained JSON document')
    .argument('<ref>', 'Feature ref (ULID, issue, slug, or dir name)')
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--session <id>', 'Session whose features the ref resolves against')
    .option('--out <file>', 'Write the export to a file instead of stdout')
    .action((ref: string, options: { projectRoot: string; session?: string; out?: string }) => {
      const sessionId = resolveSessionId(
        options.projectRoot,
        options.session ?? process.env.SE_SESSION ?? process.env.CLAUDE_SESSION_ID ?? null,
      );
      const dirName = resolveFeatureRef(options.projectRoot, sessionId, ref);
      if (!dirName) {
        console.error(`could not resolve feature "${ref}"`);
        process.exitCode = 1;
        return;
      }
      const bundle = exportFeatureBundle(options.projectRoot, dirName, new Date().toISOString());
      if (bundle.strays.length > 0) {
        const one = bundle.strays.length === 1;
        console.error(
          `**▸ ${currentDisplayName()}** · 🟡 this bundle carries ${bundle.strays.length} ${one ? 'file that does' : 'files that do'} ` +
            `not belong in it: ${bundle.strays.join(', ')}`,
        );
      }
      const json = `${JSON.stringify(bundle, null, 2)}\n`;
      if (options.out) {
        writeFileSync(options.out, json, 'utf8');
        console.log(JSON.stringify({ exported: true, feature: dirName, out: options.out }));
      } else {
        console.log(json);
      }
    });

  command
    .command('report')
    .description('Render a self-contained HTML evidence report for a feature bundle')
    .argument(
      '[ref]',
      'Feature ref (ULID, issue, slug, or dir name); defaults to the active/most-recent feature',
    )
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--session <id>', 'Session whose active feature is used when no ref is given')
    .option('--out <file>', 'Write the report to this path instead of the bundle dir report.html')
    .option('--quiet', 'Do not print the report path line', false)
    .action(
      (
        ref: string | undefined,
        options: {
          projectRoot: string;
          session?: string;
          out?: string;
          quiet?: boolean;
        },
      ) => {
        const sessionId = resolveSessionId(
          options.projectRoot,
          options.session ?? process.env.SE_SESSION ?? process.env.CLAUDE_SESSION_ID ?? null,
        );
        const active = currentFeature(options.projectRoot, sessionId);
        const dirName = resolveReportFeatureRef(options.projectRoot, sessionId, ref, active);
        if (!dirName) {
          console.error(
            ref ? `could not resolve feature "${ref}"` : 'no feature bundle found to report on',
          );
          process.exitCode = 1;
          return;
        }
        let result;
        try {
          result = writeFeatureReport(options.projectRoot, dirName, {
            sessionId,
            outPath: options.out,
          });
        } catch (error) {
          console.error(`could not render report: ${(error as Error).message}`);
          process.exitCode = 1;
          return;
        }
        if (!options.quiet) {
          const url = pathToFileURL(result.path).href;
          const ESC = String.fromCharCode(27);
          const link = `${ESC}]8;;${url}${ESC}\\report.html${ESC}]8;;${ESC}\\`;
          console.log(`**▸ ${currentDisplayName()}** · report: ${link}`);
          console.log(result.path);
        }
        console.log(JSON.stringify({ rendered: true, feature: dirName, path: result.path }));
      },
    );

  command
    .command('title')
    .description("Name this session's active change when it has no title yet, keeping its bundle")
    .argument('<title>', 'What the change builds or fixes')
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--session <id>', 'Session whose active change is titled')
    .option('--issue <ref>', 'Ticket/issue ref for the change (e.g. <number>, PQD-123)')
    .action((title: string, options: { projectRoot: string; session?: string; issue?: string }) => {
      const sessionId = resolveSessionId(
        options.projectRoot,
        options.session ?? process.env.SE_SESSION ?? process.env.CLAUDE_SESSION_ID ?? null,
      );
      const active = currentFeature(options.projectRoot, sessionId);
      if (!active) {
        console.error('no active change in this session to title');
        process.exitCode = 1;
        return;
      }
      const titled = titleActiveFeature(options.projectRoot, sessionId, title, options.issue);
      if (!titled) {
        console.error(
          `could not title ${active}: it already has a title, or "${title}" gives no usable name`,
        );
        process.exitCode = 1;
        return;
      }
      console.log(`**▸ ${currentDisplayName()}** · titled this change: ${titled}`);
      console.log(JSON.stringify({ titled: true, feature: titled }));
    });

  command
    .command('prune')
    .description('Retention: keep the N most-recent bundles, remove older non-live ones')
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--session <id>', 'Ignored (accepted for a uniform CLI interface)')
    .option('--keep <n>', 'How many non-live bundles to keep', '50')
    .action((options: { projectRoot: string; keep: string }) => {
      const keep = Number.parseInt(options.keep, 10);
      if (!Number.isInteger(keep) || keep < 0) {
        console.error(`--keep must be a non-negative integer (got "${options.keep}")`);
        process.exitCode = 1;
        return;
      }
      const result = pruneFeatureBundles(options.projectRoot, keep);
      console.log(
        `**▸ ${currentDisplayName()}** · pruned ${result.removed.length} old feature bundle${result.removed.length === 1 ? '' : 's'}`,
      );
      console.log(JSON.stringify({ removed: result.removed.length, kept: result.kept.length }));
    });

  return command;
}
