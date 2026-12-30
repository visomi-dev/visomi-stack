import { createHash, randomBytes } from 'node:crypto';

import type { Request, Response, Router } from 'express';

import type { EmbeddedAuthentication } from './api-module';
import { continuationPath, continuationSurface, type Surface, type SplitOrigins } from './web-origins';

import { isNativeReturnPath, safeReturnTo } from '@visomi-stack/web-shared-observability';

const handoffMaxAge = 60_000;
const proofPattern = /^[A-Za-z0-9_-]{43}$/;
const validProof = (value: unknown): value is string => typeof value === 'string' && proofPattern.test(value);

function redirect(response: Response, origin: string, path: string) {
  return response
    .set('cache-control', 'no-store')
    .set('referrer-policy', 'no-referrer')
    .redirect(303, origin + path);
}

function reject(response: Response) {
  return response.set('cache-control', 'no-store').status(403).json({ error: 'session_continuation_invalid' });
}

export function sessionContinuation(
  origins: SplitOrigins,
  auth: EmbeddedAuthentication,
  handoff: NonNullable<EmbeddedAuthentication['handoff']>,
) {
  const secure = origins.auth.startsWith('https:');
  const cookieName = (challenge: string) => `${secure ? '__Host-' : ''}visomi.handoff.${challenge}`;
  const cookieOptions = { secure, httpOnly: true, sameSite: 'lax', path: '/' } as const;

  function start(target: string, response: Response) {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    response.cookie(cookieName(challenge), verifier, { ...cookieOptions, maxAge: handoffMaxAge });

    return redirect(response, origins.auth, `/api/auth/handoff/issue?${new URLSearchParams({ target, challenge })}`);
  }

  function register(router: Router, surface: Surface) {
    const middleware = auth.surfaces?.[surface] ?? auth.middleware;

    if (surface === 'auth') {
      router.get('/api/auth/handoff/issue', ...middleware, async (request, response) => {
        const { challenge, target: requested } = request.query;
        const target = continuationPath(requested);

        if (!target || !validProof(challenge)) {
          return reject(response);
        }

        const owner = continuationSurface(target);

        if (auth.snapshot?.(request)?.access !== 'full') {
          return redirect(
            response,
            origins.auth,
            `/${target.slice(1, 3)}/sign-in?${new URLSearchParams({ returnTo: target.slice(3) })}`,
          );
        }

        const code = await handoff.issue(request, challenge, origins[owner], target);

        return redirect(
          response,
          origins[owner],
          `/api/auth/handoff/exchange?${new URLSearchParams({ code, challenge })}`,
        );
      });

      return;
    }

    router.get('/session/start', (request, response) => {
      const target = continuationPath(request.query['target']);

      return target && continuationSurface(target) === surface ? start(target, response) : reject(response);
    });

    router.get('/api/auth/handoff/exchange', ...middleware, async (request, response) => {
      const { code, challenge } = request.query;

      if (!validProof(code) || !validProof(challenge)) {
        return reject(response);
      }

      const name = cookieName(challenge);
      const verifier = request.headers.cookie
        ?.split(/;\s*/)
        .find((value) => value.startsWith(`${name}=`))
        ?.slice(name.length + 1);

      if (!validProof(verifier)) {
        return reject(response);
      }

      response.clearCookie(name, cookieOptions);
      const exchanged = await handoff.exchange(request, response, code, verifier, origins[surface]);
      const target = continuationPath(exchanged);

      return target ? redirect(response, origins[surface], target) : reject(response);
    });
  }

  function destination(request: Request): string {
    const language = request.path.slice(1, 3);
    const requested = request.query['returnTo'];
    const native = typeof requested === 'string' ? safeReturnTo(requested, `/${language}/`) : null;

    if (native && isNativeReturnPath(native)) {
      return `${origins.auth}/${language}${native}`;
    }

    const allowed =
      typeof requested === 'string'
        ? (continuationPath(requested) ?? continuationPath(`/app/${language}${requested}`))
        : undefined;
    const target = allowed ?? `/${language}/home`;

    return origins[continuationSurface(target)] + target;
  }

  return { destination, register, start };
}
