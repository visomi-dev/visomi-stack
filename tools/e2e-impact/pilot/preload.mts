import { startServerCapture } from './server';

await startServerCapture(process.env['VISOMI_E2E_COVERAGE_ROLE']);
