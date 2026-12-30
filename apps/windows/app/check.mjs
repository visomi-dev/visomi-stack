import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [project, target] = process.argv.slice(2);
const sdk = JSON.parse(readFileSync('../global.json', 'utf8')).sdk.version;
const unit = 'tests/VisomiStack.Tests.csproj';
const app = 'src/VisomiStack.csproj';
const e2e = '../app-e2e/VisomiStack.E2E.csproj';
const output = resolve('../../../dist/apps/windows/app');
const windows = process.platform === 'win32';

process.env.DOTNET_CLI_TELEMETRY_OPTOUT = '1';

function missing(requirement) {
  if (process.env.CI !== 'true' && (target === 'lint' || target === 'typecheck')) {
    writeSync(2, `Warning: ${requirement} is unavailable. ${project}:${target} was skipped and is uncached.\n`);
    process.exit(0);
  }

  writeSync(2, `${requirement} is required for ${project}:${target}.\n`);
  process.exit(1);
}

function dotnet(...args) {
  const result = spawnSync('dotnet', args, { stdio: 'inherit' });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`dotnet ${args[0]} failed with ${result.signal ?? `exit code ${result.status}`}.`);
  }
}

function runUiTest() {
  process.env.APP_EXECUTABLE = join(output, 'VisomiStack.exe');
  const results = mkdtempSync(join(tmpdir(), 'windows-app-e2e-'));

  try {
    dotnet('test', e2e, '--results-directory', results, '--logger', 'trx;LogFileName=e2e.trx');
    const report = readFileSync(join(results, 'e2e.trx'), 'utf8');
    const cases = report.match(/<UnitTestResult\b[^>]*>/g) ?? [];

    if (
      cases.every(
        (result) =>
          !(
            /\btestName="VisomiStack\.E2E\.TitleTests\.ShowsAccessibleTitle"/.test(result) &&
            /\boutcome="Passed"/.test(result)
          ),
      )
    ) {
      throw new Error('The FlaUI title test did not pass.');
    }
  } finally {
    rmSync(results, { recursive: true, force: true });
  }
}

if (!windows && (process.env.CI === 'true' || project === 'windows-app-e2e' || target === 'build')) {
  missing('Windows');
}

const version = spawnSync('dotnet', ['--version'], { encoding: 'utf8' });

if (version.status !== 0 || version.stdout.trim() !== sdk) {
  missing(`.NET SDK ${sdk}`);
}

const testProject = project === 'windows-app-e2e' ? e2e : unit;

switch (target) {
  case 'lint':
    dotnet('format', testProject, '--verify-no-changes');

    if (project === 'windows-app') {
      dotnet('format', 'core/VisomiStack.Core.csproj', '--verify-no-changes');

      if (!windows) {
        missing('Windows for WinUI');
      }

      dotnet('format', app, '--verify-no-changes');
    }

    break;
  case 'typecheck':
    dotnet('build', testProject);

    if (project === 'windows-app') {
      if (!windows) {
        missing('Windows for WinUI');
      }

      dotnet('build', app);
    }

    break;
  case 'test':
    dotnet('test', unit, '--', 'RunConfiguration.TreatNoTestsAsError=true');
    break;
  case 'build':
    dotnet('publish', app, '--configuration', 'Release', '--output', output);
    break;
  case 'e2e':
    runUiTest();
    break;
  default:
    throw new Error(`Unknown Windows target: ${project}:${target}`);
}
