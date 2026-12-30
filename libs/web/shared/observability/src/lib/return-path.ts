import { authPage, isVaultPath, legacyVaultPath, unmountVaultPath, vaultPath } from './application-paths';

const uuidPathSegment = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const cloudReturnPath = new RegExp(`^/db-example/cloud(?:/(?:join|${uuidPathSegment}/${uuidPathSegment}))?$`);
const hybridReturnPath = new RegExp(`^/db-example(?:/${uuidPathSegment}/${uuidPathSegment}/${uuidPathSegment})?$`);
const vaultReturnUuid =
  /^(?:[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

export function isNativeReturnPath(path: string): boolean {
  return Boolean(
    path.length <= 8192 &&
    path.startsWith(`/${authPage.nativeSignIn}?`) &&
    !path.includes('#') &&
    path.length > authPage.nativeSignIn.length + 2,
  );
}

export function safeReturnTo(value: string | null, base: string, single = false): string | null {
  if (
    !value ||
    value.includes('\\') ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  ) {
    return null;
  }

  let path = value.replace(/^\/app\/(?:en|es)(?=\/|$)/, '') || '/';

  if (path.startsWith(base)) {
    path = `/${path.slice(base.length)}`;
  }

  if (!path.startsWith('/') || path.startsWith('//')) {
    return null;
  }

  const native = single && path.startsWith('/auth/') ? path.slice('/auth'.length) : path;

  if (isNativeReturnPath(native)) {
    return native;
  }

  const { vault, normalized } = returnRoute(path, single);

  path = normalized;

  if (single && ['/google/manage', '/auth/google/manage'].includes(path)) {
    return '/auth/google/manage';
  }

  const mapped = (validated: string | null) => (vault && validated ? vaultPath(validated, true) : validated);

  return mapped(validateReturnRoute(path));
}

function returnRoute(path: string, single: boolean) {
  if (single && isVaultPath(path)) {
    return { vault: true, normalized: unmountVaultPath(path) };
  }

  const url = new URL(path, 'https://internal.invalid');

  return { vault: single && legacyVaultPath(url.pathname, url.searchParams), normalized: path };
}

function validateReturnRoute(path: string): string | null {
  const pathname = path.split(/[?#]/, 1)[0];

  if (/^\/notifications\/?$/.test(pathname)) {
    return path === pathname ? '/notifications' : null;
  }

  if (/^\/(?:db-example\/vault\/?|(?:vault\/)?unlock\/?|)$/.test(pathname)) {
    return vaultReturn(path, pathname);
  }

  if (cloudReturnPath.test(pathname) || hybridReturnPath.test(pathname)) {
    return path === pathname ? pathname : null;
  }

  if (
    !/^\/(?:home|account|security(?:\/(?:passkeys|password|google|totp|recovery-codes|sessions|devices\/review))?)\/?$/.test(
      pathname,
    )
  ) {
    return null;
  }

  return accountReturn(path, pathname);
}

function vaultReturn(path: string, pathname: string): string | null {
  if (path === pathname) {
    return /\/unlock\/?$/.test(pathname) ? null : '/';
  }

  const { hash, searchParams } = new URL(path, 'https://internal.invalid');
  const target = {
    tenantId: searchParams.get('tenantId') ?? '',
    scopeId: searchParams.get('scopeId') ?? '',
    objectId: searchParams.get('objectId') ?? '',
  };

  return !hash && searchParams.size === 3 && Object.values(target).every((id) => vaultReturnUuid.test(id))
    ? `/?${new URLSearchParams(target)}`
    : null;
}

function accountReturn(path: string, pathname: string): string | null {
  const url = new URL(path, 'https://internal.invalid');

  if (pathname === '/security' && url.searchParams.has('tenantId')) {
    const keys = ['tenantId', 'scopeId', 'objectId'];
    const backed = url.searchParams.get('sample') === 'vault-backup';

    const recovering = backed && !url.searchParams.has('requestId') && url.searchParams.get('recover') === 'words';

    if (backed && url.searchParams.has('requestId')) {
      keys.push('requestId');
    }

    return !url.hash &&
      url.searchParams.size === keys.length + Number(backed) + Number(recovering) &&
      keys.every((key) => vaultReturnUuid.test(url.searchParams.get(key) ?? ''))
      ? pathname + url.search
      : null;
  }

  if (
    url.search &&
    !(
      pathname === '/security/devices/review' &&
      url.searchParams.size === 1 &&
      /^[a-f0-9-]{36}$/.test(url.searchParams.get('requestId') ?? '')
    )
  ) {
    return null;
  }

  return pathname + url.search;
}
