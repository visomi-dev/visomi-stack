/* global importScripts, pushPresentation */
importScripts('./push-config.js');

const scope = self.registration.scope;

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function readNotice(value) {
  if (!value || typeof value !== 'object' || value.v !== 1 || Object.keys(value).length !== 2) {
    return undefined;
  }

  if (typeof value.kind === 'string' && Object.hasOwn(pushPresentation.notices, value.kind)) {
    return value.kind;
  }

  return undefined;
}

async function windowsInScope() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

  return windows.filter((client) => client.url.startsWith(scope));
}

self.addEventListener('push', (event) => {
  let kind;

  try {
    kind = readNotice(event.data?.json());
  } catch {
    // A malformed payload cannot supply text or a navigation target.
  }

  kind ??= pushPresentation.fallback;
  const notice = pushPresentation.notices[kind];

  // Apple requires a user-visible notification for each push, even with an open window.
  event.waitUntil(
    self.registration.showNotification(pushPresentation.name, {
      body: notice.body,
      icon: pushPresentation.icon,
      tag: kind,
      data: { v: 1, kind },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const kind = readNotice(event.notification.data) ?? pushPresentation.fallback;

  event.waitUntil(
    (async () => {
      const windows = await windowsInScope();
      const client = windows.find((item) => item.focused) ?? windows[0];

      if (client) {
        const navigation = requestNavigation(client, kind);

        await client.focus().catch(() => undefined);

        const acknowledged = await navigation;

        if (acknowledged) {
          return;
        }
      }

      await self.clients.openWindow(pushPresentation.notices[kind].url);
    })(),
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    windowsInScope().then((windows) => {
      for (const client of windows) {
        client.postMessage({ type: 'stack:push-changed' });
      }
    }),
  );
});

function requestNavigation(client, kind) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (handled) => {
      clearTimeout(timer);
      port1.close();
      resolve(handled);
    };
    const timer = setTimeout(() => finish(false), 800);

    port1.onmessage = ({ data }) => finish(data === true);

    try {
      client.postMessage({ type: 'stack:push-open', kind }, [port2]);
    } catch {
      port2.close();
      finish(false);
    }
  });
}
