type Browser = Window & typeof globalThis;

export function pushSupport(view: Browser): 'available' | 'install' | 'unsupported' {
  const { userAgent, platform, maxTouchPoints } = view.navigator;
  const ios = /iPhone|iPad|iPod/i.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
  const standalone =
    (view.navigator as Navigator & { standalone?: boolean }).standalone ??
    view.matchMedia('(display-mode: standalone)').matches;

  if (ios && !standalone) {
    return 'install';
  }

  return view.PushManager && view.Notification && view.navigator.serviceWorker ? 'available' : 'unsupported';
}

export function applicationKey(key: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (character) => character.charCodeAt(0));
}

export function usesApplicationKey(subscription: PushSubscription, key: string): boolean {
  const current = subscription.options.applicationServerKey;

  if (!current) {
    return true;
  }

  const expected = applicationKey(key);

  return (
    current.byteLength === expected.length && new Uint8Array(current).every((byte, index) => byte === expected[index])
  );
}
