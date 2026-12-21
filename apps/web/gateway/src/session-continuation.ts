import { randomBytes } from 'node:crypto';

import type { Request, Response, Router } from 'express';

import type { EmbeddedAuthentication } from './api-module';
import { continuationPath, documentOwner, type Surface, type WebOrigins } from './web-origins';

type Destination = Exclude<Surface, 'auth'>;
type Continuation = {
  surface: Destination;
  target: string;
  proof: string;
  expires: number;
  sessionCookie?: string;
};

const expiration = 60_000;
const nonce = () => randomBytes(32).toString('base64url');

const redirect = (response: Response, origin: string, path: string) =>
  response
    .set('cache-control', 'no-store')
    .set('referrer-policy', 'no-referrer')
    .redirect(303, origin + path);
const reject = (response: Response) =>
  response.set('cache-control', 'no-store').status(403).json({ error: 'session_continuation_invalid' });

export function sessionContinuation(origins: WebOrigins, auth: EmbeddedAuthentication) {
  const entries = new Map<string, Continuation>();
  const secure = origins.auth.startsWith('https:');
  const cookieName = secure ? '__Host-visomi.continuation' : 'visomi.continuation';
  const cookieOptions = { secure, httpOnly: true, sameSite: 'lax', path: '/' } as const;

  function entry(request: Request): [string, Continuation] | undefined {
    const key = request.query['state'];
    const state = typeof key === 'string' ? entries.get(key) : undefined;

    return typeof key === 'string' && state && state.expires > Date.now() ? [key, state] : undefined;
  }

  function start(surface: Destination, request: Request, response: Response): void {
    const target =
      continuationPath(request.originalUrl) ??
      `/app/${request.path.startsWith('/app/es') ? 'es' : 'en'}/${surface === 'app' ? 'home' : 'db-example/vault'}`;
    const now = Date.now();

    for (const [key, value] of entries) {
      if (value.expires <= now) {
        entries.delete(key);
      }
    }

    if (entries.size >= 2048) {
      response.set('cache-control', 'no-store').sendStatus(503);

      return;
    }

    const state = nonce();
    const proof = nonce();

    entries.set(state, { surface, target, proof, expires: now + expiration });
    response.cookie(cookieName, proof, { ...cookieOptions, maxAge: expiration });
    redirect(response, origins.auth, `/session/continue?state=${state}`);
  }

  function register(router: Router, surface: Surface): void {
    if (surface === 'auth') {
      router.get('/session/continue', ...auth.middleware, (request, response) => {
        const match = entry(request);

        if (!match?.[1] || match[1].sessionCookie) {
          return reject(response);
        }

        const [state, data] = match;
        const sessionCookie = auth.continuationCookie?.(request);

        if (!sessionCookie) {
          entries.delete(state);

          const language = data.target.slice(5, 7);
          const returnTo = data.target.slice(7);

          return redirect(response, origins.auth, `/app/${language}/auth/sign-in?${new URLSearchParams({ returnTo })}`);
        }

        data.sessionCookie = sessionCookie;

        return redirect(response, origins[data.surface], `/session/complete?state=${state}`);
      });

      return;
    }

    router.get('/session/complete', (request, response) => {
      const match = entry(request);
      const proof = request.headers.cookie?.split(/;\s*/).find((value) => value.startsWith(`${cookieName}=`));

      if (match?.[1].surface !== surface || proof !== `${cookieName}=${match[1].proof}`) {
        return reject(response);
      }

      const [state, data] = match;

      if (!data.sessionCookie || !auth.writeContinuationCookie) {
        return reject(response);
      }

      entries.delete(state);
      response.clearCookie(cookieName, cookieOptions);
      auth.writeContinuationCookie(response, data.sessionCookie);

      return redirect(response, origins[surface], data.target);
    });
  }

  function destination(request: Request): string {
    const language = request.path.startsWith('/app/es') ? 'es' : 'en';
    const requested = request.query['returnTo'];
    const target =
      continuationPath(typeof requested === 'string' ? `/app/${language}${requested}` : undefined) ??
      `/app/${language}/home`;
    const owner = documentOwner(
      target.slice(7).split('?', 1)[0],
      Object.fromEntries(new URLSearchParams(target.split('?')[1])),
    );

    return origins[owner] + target;
  }

  return { destination, register, start };
}
