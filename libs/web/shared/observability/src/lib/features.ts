export const telemetryFeatures = [
  'api',
  'app',
  'auth',
  'blog',
  'cloud',
  'observability',
  'realtime',
  'site',
  'vault',
] as const;

export type TelemetryFeature = (typeof telemetryFeatures)[number];
