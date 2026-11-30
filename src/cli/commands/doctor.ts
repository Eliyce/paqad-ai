import { Command } from 'commander';

import { HealthChecker } from '@/health/index.js';

export function createDoctorCommand(): Command {
  return new Command('doctor')
    .description('Check framework health and suggest fixes')
    .option('--project-root <path>', 'Project root', process.cwd())
    .option(
      '--check-remotes',
      'Also ask each git remote, over the network with a time limit, whether it holds paqad checkpoint refs',
    )
    .action(async (options: { projectRoot: string; checkRemotes?: boolean }) => {
      const report = await new HealthChecker({ checkRemotes: options.checkRemotes === true }).run(
        options.projectRoot,
      );
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.overall_status === 'fail' ? 1 : 0;
    });
}
