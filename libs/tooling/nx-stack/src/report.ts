import type { Report } from './check';
import { spec } from './spec/spec';

export function humanReport(report: Report): string {
  return [
    ...report.findings.map(
      ({ severity, status, rule, path, message }) => `${severity} [${status}] ${rule} ${path}: ${message}`,
    ),
    ...report.problems.map((message) => `error: ${message}`),
    report.failed ? 'Stack check failed.' : 'Stack check passed.',
  ].join('\n');
}

export function sarifReport(report: Report) {
  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [
      {
        tool: {
          driver: {
            name: 'stack-check',
            version: spec.version,
            rules: spec.rules.map(({ id, severity }) => ({
              id,
              defaultConfiguration: { level: severity === 'warn' ? 'warning' : 'error' },
            })),
          },
        },
        results: report.findings.map(({ rule, severity, status, path, message }) => ({
          ruleId: rule,
          level: severity === 'warn' ? 'warning' : 'error',
          message: { text: message },
          locations: [
            { physicalLocation: { artifactLocation: { uri: path.split('/').map(encodeURIComponent).join('/') } } },
          ],
          suppressions: status === 'open' ? [] : [{ kind: 'external', status: 'accepted', justification: status }],
        })),
        invocations: [
          {
            executionSuccessful: report.problems.length === 0,
            toolExecutionNotifications: report.problems.map((message) => ({
              level: 'error',
              message: { text: message },
            })),
          },
        ],
      },
    ],
  };
}
