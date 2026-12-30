import { createECDH } from 'node:crypto';

export type WebPushConfig = { publicKey: string; privateKey: string; subject: string };

export function webPushConfig(env: NodeJS.ProcessEnv): WebPushConfig | undefined {
  const { WEB_PUSH_PUBLIC_KEY: publicKey, WEB_PUSH_PRIVATE_KEY: privateKey, WEB_PUSH_SUBJECT: subject } = env;

  if (publicKey === undefined && privateKey === undefined && subject === undefined) {
    return undefined;
  }

  try {
    if (
      !subject ||
      !validSubject(subject) ||
      !publicKey ||
      !privateKey ||
      !/^B[A-P][A-Za-z0-9_-]{84}[AEIMQUYcgkosw048]$/.test(publicKey) ||
      !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(privateKey)
    ) {
      throw new Error();
    }

    const key = createECDH('prime256v1');

    key.setPrivateKey(Buffer.from(privateKey, 'base64url'));

    if (key.getPublicKey().toString('base64url') !== publicKey) {
      throw new Error();
    }

    return { publicKey, privateKey, subject };
  } catch {
    throw new Error('web_push_configuration_invalid');
  }
}

function validSubject(subject: string): boolean {
  const contact = /\s/.test(subject) ? null : URL.parse(subject);

  if (contact?.protocol === 'https:') {
    return Boolean(
      contact.hostname && contact.hostname !== 'localhost' && !contact.username && !contact.password && !contact.hash,
    );
  }

  return (
    contact?.protocol === 'mailto:' &&
    /^[^@/?#%]+@[^@/?#%]+$/.test(contact.pathname) &&
    !contact.search &&
    !contact.hash
  );
}
