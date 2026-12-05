import { startServerCapture } from './server';

await startServerCapture(process.env['E2E_COVERAGE_ROLE']);
