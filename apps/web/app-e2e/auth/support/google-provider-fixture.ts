export const mockGoogle = () => {
  let callback: (result: { credential: string }) => void;
  let initialized = 0;
  let renders = 0;

  Object.defineProperty(window, 'google', {
    value: {
      accounts: {
        id: {
          initialize: (options: { callback: typeof callback }) => {
            callback = options.callback;
            initialized++;
          },
          renderButton: (element: HTMLElement, options: Record<string, string>) => {
            const frame = document.createElement('div');
            const button = document.createElement('button');

            // GIS reserves frame space outside the visible control. Flex shrinking must not narrow it.
            frame.style.display = 'flex';
            frame.style.width = `${Number(options['width']) + 20}px`;
            button.type = 'button';
            button.textContent = 'Synthetic Google account';
            button.style.width = `${options['width']}px`;
            button.style.height = '40px';
            button.style.margin = '0 10px';
            button.setAttribute('data-initialized', String(initialized));
            button.setAttribute('data-renders', String(++renders));
            for (const [key, value] of Object.entries(options)) {
              button.setAttribute(`data-google-${key}`, value);
            }
            button.onclick = () => callback({ credential: 'synthetic-id-token' });
            frame.append(button);
            element.replaceChildren(frame);
          },
          cancel: () => undefined,
        },
      },
    },
  });
};

export function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, release };
}

export const enabledGoogle = {
  passkey: true,
  password: true,
  totp: false,
  google: { enabled: true, clientId: 'synthetic-client' },
};

export const googleFlow = {
  flowId: '22222222-2222-4222-8222-222222222222',
  expiresAt: '2099-01-01T00:00:00Z',
  nonce: 'synthetic-nonce',
  clientId: 'synthetic-client',
};
