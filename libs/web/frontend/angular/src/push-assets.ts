import type { RequestHandler } from 'express';

import english from './locales/messages.xlf';
import spanish from './locales/messages.es.xlf';
import { pushDefinition } from './app/notifications/push-definition';

import { applicationMount, vaultPath } from '@visomi-stack/web-shared-observability';

function noticeMessage(locale: 'en' | 'es', id: string): string {
  // System copy is plain text. The same message IDs are used by the Angular locale catalogs.
  const catalog = locale === 'es' ? spanish : english;
  const field = locale === 'es' ? 'target' : 'source';
  const unit = catalog.match(new RegExp(`<trans-unit id="${id}"[^>]*>([\\s\\S]*?)</trans-unit>`))?.[1];
  const text = unit?.match(new RegExp(`<${field}>([^<]+)</${field}>`))?.[1];

  if (!text) {
    throw new Error('push_notice_translation_missing');
  }

  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

  return text.replaceAll(/&(amp|lt|gt|quot|apos);/g, (_entity, key: keyof typeof entities) => entities[key]);
}

export function pushAssets({ single, enabled }: { single: boolean; enabled: boolean }): RequestHandler {
  return (request, response, next) => {
    const path = single ? request.path.slice(applicationMount.length) : request.path;
    const match = /^\/(en|es)\/(push-config\.js|push\.webmanifest)$/.exec(path);

    if (!match || !['GET', 'HEAD'].includes(request.method)) {
      return next();
    }

    if (!enabled) {
      return response.set('Cache-Control', 'no-store').sendStatus(404);
    }

    const locale = match[1] === 'es' ? 'es' : 'en';
    const base = `${single ? applicationMount : ''}/${locale}/`;
    const { icons, name } = pushDefinition;
    const localUrl = (target: string) => base + vaultPath(target, single).slice(1);

    response.set('Cache-Control', 'no-cache');

    if (match[2] === 'push.webmanifest') {
      return response.type('application/manifest+json').send({
        id: single ? applicationMount : '/',
        name,
        short_name: name,
        lang: locale,
        start_url: localUrl(pushDefinition.notices.test.path),
        scope: single ? `${applicationMount}/` : '/',
        display: 'standalone',
        icons,
      });
    }

    const notices = Object.fromEntries(
      Object.entries(pushDefinition.notices).map(([kind, { path: target, message }]) => [
        kind,
        { body: noticeMessage(locale, message), url: localUrl(target) },
      ]),
    );
    const presentation = { name, notices, fallback: pushDefinition.fallback, icon: base + icons[0].src };

    return response.type('text/javascript').send(`const pushPresentation = ${JSON.stringify(presentation)};\n`);
  };
}
