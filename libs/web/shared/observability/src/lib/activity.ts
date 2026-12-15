import type { BrowserApplication } from './contract';
import type { TelemetryFeature } from './features';

const browserFlowFeatures = {
  signup: 'auth',
  email_verify: 'auth',
  signin_passkey: 'auth',
  signin_password: 'auth',
  signin_google: 'auth',
  recovery: 'auth',
  vault_pairing: 'vault',
  vault_unlock: 'vault',
  telemetry_example: 'observability',
} as const satisfies Record<string, TelemetryFeature>;

export const browserFlows = Object.keys(browserFlowFeatures) as BrowserFlow[];

const browserUsageFeatures = {
  app_opened: 'app',
  auth_opened: 'auth',
  vault_opened: 'vault',
  cloud_opened: 'cloud',
  observability_opened: 'observability',
  realtime_connected: 'realtime',
  site_opened: 'site',
  blog_opened: 'blog',
} as const satisfies Record<string, TelemetryFeature>;

const browserUsageEvents = Object.keys(browserUsageFeatures) as BrowserUsageEvent[];

export function browserFlowFeature(flow: BrowserFlow): TelemetryFeature {
  return browserFlowFeatures[flow];
}

export function isBrowserUsageEvent(value: unknown): value is BrowserUsageEvent {
  return includesValue(browserUsageEvents, value);
}

export function browserUsageFeature(event: BrowserUsageEvent): TelemetryFeature {
  return browserUsageFeatures[event];
}

export function browserActivityApplication(activity: BrowserActivity): BrowserApplication {
  if (activity.kind === 'usage') {
    const feature = browserUsageFeature(activity.event);

    if (feature === 'blog' || feature === 'site') {
      return 'web-site';
    }
  }

  return 'web-app';
}

export const browserOutcomes = ['success', 'cancelled', 'error'] as const;
export const vaultPhases = [
  'click_to_webauthn',
  'webauthn_result',
  'code_exchange',
  'approval_to_install',
  'first_verified_sync',
] as const;
export const vaultTemperatures = ['warm', 'cold'] as const;
export const prfOutputs = ['none', 'first', 'both'] as const;

export type BrowserFlow = keyof typeof browserFlowFeatures;
export type BrowserUsageEvent = keyof typeof browserUsageFeatures;
export type BrowserOutcome = (typeof browserOutcomes)[number];
export type VaultPhase = (typeof vaultPhases)[number];
export type VaultTemperature = (typeof vaultTemperatures)[number];
export type PrfOutputs = (typeof prfOutputs)[number];
export type BrowserActivity =
  | { kind: 'flow'; flow: BrowserFlow; outcome: BrowserOutcome; durationMs: number }
  | {
      kind: 'vault_phase';
      phase: VaultPhase;
      outcome: BrowserOutcome;
      temperature?: VaultTemperature;
      prfOutputs?: PrfOutputs;
      durationMs: number;
    }
  | { kind: 'session_lost' }
  | { kind: 'usage'; event: BrowserUsageEvent };

export type BrowserActivityTiming =
  | Omit<Extract<BrowserActivity, { kind: 'flow' }>, 'durationMs'>
  | Omit<Extract<BrowserActivity, { kind: 'vault_phase' }>, 'durationMs'>;

export const maximumActivityDurationMs = 3_600_000;

export function includesValue<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return allowed.some((candidate) => candidate === value);
}

/** Both sides reject unknown fields and values before accepting an activity. */
export function isBrowserActivity(value: unknown): value is BrowserActivity {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  const { kind, durationMs, outcome, flow, event } = input;

  if (kind === 'session_lost') {
    return keys.length === 1 && keys[0] === 'kind';
  }

  if (kind === 'usage') {
    return isBrowserUsageEvent(event) && keys.length === 2 && keys.includes('kind') && keys.includes('event');
  }

  if (!validTiming(durationMs, outcome)) {
    return false;
  }

  if (kind === 'flow') {
    return (
      includesValue(browserFlows, flow) && keys.every((key) => ['kind', 'flow', 'outcome', 'durationMs'].includes(key))
    );
  }

  return kind === 'vault_phase' && isVaultPhase(input, keys);
}

function validTiming(durationMs: unknown, outcome: unknown): boolean {
  return (
    typeof durationMs === 'number' &&
    Number.isInteger(durationMs) &&
    durationMs >= 0 &&
    durationMs <= maximumActivityDurationMs &&
    includesValue(browserOutcomes, outcome)
  );
}

function isVaultPhase(input: Record<string, unknown>, keys: string[]): boolean {
  const { phase, temperature, prfOutputs: outputs } = input;

  if (Object.hasOwn(input, 'prfOutputs') && (phase !== 'webauthn_result' || !includesValue(prfOutputs, outputs))) {
    return false;
  }

  return (
    includesValue(vaultPhases, phase) &&
    (!Object.hasOwn(input, 'temperature') || includesValue(vaultTemperatures, temperature)) &&
    keys.every((key) => ['kind', 'phase', 'outcome', 'durationMs', 'temperature', 'prfOutputs'].includes(key))
  );
}
