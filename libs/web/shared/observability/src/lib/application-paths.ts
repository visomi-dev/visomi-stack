export const applicationMount = '/app';
export const vaultPageHeader = 'x-vault-page';
export const authSegment = 'auth';

export const authPage = {
  signIn: 'sign-in',
  nativeSignIn: 'native/sign-in',
  passwordSignIn: 'sign-in/password',
  verifySignIn: 'sign-in/verify',
  signUp: 'sign-up',
  passwordSignUp: 'sign-up/password',
  forgotPassword: 'forgot-password',
  resetPassword: 'reset-password',
  verifyEmail: 'verify-email',
  enrollPasskey: 'passkeys/enroll',
  manageGoogle: 'google/manage',
  verifyGoogleEmail: 'google/verify-email',
  reauthenticate: 'reauthenticate',
  recovery: 'recovery',
  verifyRecovery: 'recovery/verify',
  enrollRecovery: 'recovery/enroll',
  deviceApproval: 'device-approval',
} as const;

const authPages = new Set(Object.values(authPage).map((path) => `/${path}`));

export function isAuthPage(path: string): boolean {
  return authPages.has(path.replace(/\/$/, ''));
}

export function authPath(path: string, single: boolean): string {
  return single && isAuthPage(path.split(/[?#]/, 1)[0]) ? `/${authSegment}${path}` : path;
}

export function unmountAuthPath(path: string): string {
  return path.replace(/^\/auth(?=\/|$)/, '') || '/';
}

export const vaultSegment = 'vault';

export function vaultPath(path: string, single: boolean): string {
  if (!single || isVaultPath(path)) {
    return path;
  }

  return `/${vaultSegment}${path === '/' ? '' : path}`;
}

export function isMountedVaultPath(path: string): boolean {
  return path.startsWith(`${applicationMount}/`) && isVaultPath(path);
}

export function isVaultPath(url: string): boolean {
  const path = url.replace(/^\/app\/(?:en|es)(?=\/|$)/, '');

  try {
    return vaultRoot.test(decodeURIComponent(path));
  } catch {
    return vaultRoot.test(path);
  }
}

const vaultRoot = new RegExp(`^/${vaultSegment}(?:[/;?#]|$)`, 'i');

export function unmountVaultPath(path: string): string {
  const suffix = path.slice(vaultSegment.length + 1);

  return suffix.startsWith('/') ? suffix : `/${suffix}`;
}

export function legacyVaultPath(path: string, query: URLSearchParams): boolean {
  if (/^\/notifications\/?$/.test(path)) {
    return true;
  }

  if (/^\/security\/?$/.test(path)) {
    return query.has('tenantId') || query.get('sample') === 'vault-backup';
  }

  return /^\/db-example(?:\/|$)/.test(path) && !/^\/db-example\/cloud(?:\/|$)/.test(path);
}
