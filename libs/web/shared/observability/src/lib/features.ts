export const telemetryFeatures = [
  'api',
  'app',
  'auth',
  'blog',
  'cloud',
  'observability',
  'realtime',
  'mail',
  'site',
  'vault',
] as const;

export type TelemetryFeature = (typeof telemetryFeatures)[number];
