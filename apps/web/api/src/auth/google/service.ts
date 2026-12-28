import { randomBytes, randomUUID } from 'node:crypto';

import { authSchema, DATABASE, type Database } from '@visomi-stack/backend-db';
import { inject } from '@visomi-stack/backend-shared';
import { AuthHttpError, HttpError } from '@visomi-stack/web-backend-shared';
import { and, desc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { OAuth2Client, type TokenPayload } from 'google-auth-library';

import { normalizeEmail } from '../email/normalization';
import { AUTH_CONFIG, type AuthConfig } from '../shared/config';
import { Flows, unavailable, type Flow } from '../shared/flows';
import {
  invalidate,
  lastMethod,
  lockEmail,
  lockIdentity,
  principal,
  requireFull,
  updatedPrincipal,
  type Transaction,
  type User,
} from '../shared/identity';
import { requireFresh } from '../shared/security';

import {
  authorizationRequest,
  googleCallbackPath,
  googleFallback,
  googlePage,
  googleRetry,
  googleStateHash,
  googleVerifier,
  type GoogleDestination,
  type GoogleIntent,
  type GoogleReply,
} from './redirect';

const { users, credentials, flows, federatedIdentities } = authSchema;
const purposes = ['google_login', 'google_link', 'google_reauth'] as const;

export class Google {
  private readonly database = inject<Database>(DATABASE);
  private readonly config = inject<AuthConfig>(AUTH_CONFIG);
  private readonly proofs = inject(Flows);

  private readonly client = this.config.singleOrigin
    ? new OAuth2Client({
        clientId: this.config.googleClientId,
        clientSecret: this.config.googleClientSecret,
        redirectUri: this.config.origin + googleCallbackPath,
        transporterOptions: { timeout: 5000, retryConfig: { retry: 0 }, redirect: 'error' },
      })
    : new OAuth2Client(this.config.googleClientId);

  get usesRedirect(): boolean {
    return this.config.singleOrigin === true;
  }

  async start(sid: string, intent: GoogleIntent, current?: Express.User) {
    const clientId = this.requireClient();
    const nonce = randomBytes(32).toString('base64url');
    const flow = await this.startFlow(sid, intent, { nonce }, current);

    return { flowId: flow.id, nonce, clientId, expiresAt: flow.expiresAt };
  }

  async startRedirect(sid: string, intent: GoogleIntent, destination: GoogleDestination, current?: Express.User) {
    this.requireClient();
    const { authorizationUrl, nonce, stateHash } = authorizationRequest(this.client, this.config.secret, sid);

    await this.startFlow(sid, intent, { nonce, googleStateHash: stateHash, googleDestination: destination }, current);

    return { authorizationUrl };
  }

  async complete(sid: string, id: string, idToken: string, current?: Express.User) {
    const clientId = this.requireClient();
    const reserved = await this.proofs.reserve(sid, id);

    if (!isGoogleFlow(reserved) || !reserved.data.nonce || reserved.data.googleStateHash) {
      throw unavailable();
    }

    const payload = await this.verifyToken(idToken, clientId, reserved.data.nonce);

    return this.completeProof(sid, reserved, payload, current);
  }

  async callback(sid: string, reply: GoogleReply | undefined, current?: Express.User) {
    let destination = googleFallback;
    let intent: GoogleIntent = 'login';

    try {
      const clientId = this.requireClient();

      if (!reply) {
        throw unavailable();
      }

      const flow = await this.consumeRedirect(sid, reply.state);

      if (!flow?.data.googleDestination || !flow.data.nonce) {
        throw unavailable();
      }

      destination = flow.data.googleDestination;
      intent = googleIntent(flow.purpose);

      if (flow.expiresAt.getTime() <= Date.now() || (intent === 'login' && current)) {
        throw unavailable();
      }

      if ('result' in reply) {
        return { location: failedRedirect(destination, intent, reply.result) };
      }

      const { tokens } = await this.client.getToken({
        code: reply.code,
        codeVerifier: googleVerifier(this.config.secret, sid, reply.state),
      });
      const payload = await this.verifyToken(tokens.id_token ?? '', clientId, flow.data.nonce);
      const proof = await this.proofs.create(sid, flow.purpose, {
        userId: flow.userId,
        authVersion: flow.authVersion,
        data: { nonce: flow.data.nonce, googleDestination: destination },
        expiresAt: flow.expiresAt,
      });
      const completed = await this.completeProof(sid, proof, payload, current);

      if (completed.pending) {
        return { location: googlePage(destination, '/google/verify-email') };
      }

      return {
        user: completed.user,
        location: googlePage(destination, destination.returnTo ?? googleSuccess(intent)),
        failureLocation: failedRedirect(destination, intent, 'failed'),
      };
    } catch {
      // Provider errors may contain the token request and credentials.
      return { location: failedRedirect(destination, intent, 'failed') };
    }
  }

  async pending(sid: string) {
    if (!this.usesRedirect || !this.config.googleClientId) {
      return null;
    }

    const [pending] = await this.database
      .select()
      .from(flows)
      .where(
        and(
          eq(flows.sessionId, sid),
          inArray(flows.purpose, purposes),
          isNull(flows.consumedAt),
          isNotNull(flows.codeHash),
          gt(flows.expiresAt, new Date()),
          sql`${flows.data} ? 'googleDestination'`,
        ),
      )
      .orderBy(desc(flows.createdAt), desc(flows.id))
      .limit(1);

    if (!pending) {
      return null;
    }

    return {
      flowId: pending.id,
      expiresAt: pending.expiresAt,
      returnTo: pending.data.googleDestination?.returnTo ?? googleSuccess(googleIntent(pending.purpose)),
    };
  }

  async emailComplete(sid: string, id: string, code: string, current?: Express.User) {
    const flow = await this.proofs.reserve(sid, id);

    this.proofs.code(flow, code);

    return this.finish(sid, id, current, code);
  }

  async unlink(sid: string, current: Express.User, identityId: string) {
    requireFull(current);
    requireFresh(current, this.config);

    return this.database.transaction(async (tx) => {
      const user = await lockIdentity(tx, sid, current);
      const [identity] = await tx
        .select()
        .from(federatedIdentities)
        .where(
          and(
            eq(federatedIdentities.id, identityId),
            eq(federatedIdentities.userId, user.id),
            isNull(federatedIdentities.revokedAt),
          ),
        );

      if (!identity) {
        throw new HttpError(404, 'identity_not_found');
      }

      await lastMethod(tx, user, 'google', identityId, Boolean(this.config.googleClientId));

      await tx.update(federatedIdentities).set({ revokedAt: new Date() }).where(eq(federatedIdentities.id, identityId));

      const updated = await invalidate(tx, user.id, sid);

      return current.method === 'google' && current.methodId === identityId ? null : updatedPrincipal(updated, current);
    });
  }

  private requireClient(): string {
    if (!this.config.googleClientId) {
      throw new HttpError(404, 'google_disabled');
    }

    return this.config.googleClientId;
  }

  private startFlow(sid: string, intent: GoogleIntent, data: Flow['data'], current?: Express.User) {
    const user = intent === 'login' ? undefined : requireFull(current);

    if (intent === 'link') {
      requireFresh(user, this.config);
    }

    return this.proofs.create(sid, `google_${intent}`, {
      ...(user && { userId: user.id, authVersion: user.version }),
      data,
    });
  }

  private async consumeRedirect(sid: string, state: string) {
    const [flow] = await this.database
      .update(flows)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(flows.sessionId, sid),
          inArray(flows.purpose, purposes),
          isNull(flows.consumedAt),
          sql`${flows.data}->>'googleStateHash' = ${googleStateHash(this.config.secret, sid, state)}`,
        ),
      )
      .returning();

    return flow;
  }

  private async completeProof(sid: string, reserved: Flow, payload: TokenPayload, current?: Express.User) {
    const id = reserved.id;
    const { sub: subject } = payload;
    const email = normalizeEmail(payload.email);
    const authoritative = email.endsWith('@gmail.com') || Boolean(payload.hd);
    const issuer = 'https://accounts.google.com';

    // Burn the provider nonce before applying the result or sending another challenge.
    await this.database.transaction(async (tx) => {
      const flow = await this.proofs.locked(tx, sid, id, reserved.purpose);

      if (flow.data.nonce !== reserved.data.nonce) {
        throw unavailable();
      }

      await tx
        .update(flows)
        .set({ data: { issuer, subject, providerEmail: email } })
        .where(eq(flows.id, id));
    });

    if (!authoritative) {
      const next = await this.proofs.create(
        sid,
        reserved.purpose,
        {
          userId: reserved.userId ?? undefined,
          authVersion: reserved.authVersion ?? undefined,
          email,
          data: { issuer, subject, providerEmail: email, googleDestination: reserved.data.googleDestination },
        },
        true,
      );

      await this.database.update(flows).set({ consumedAt: new Date() }).where(eq(flows.id, id));

      return { pending: { flowId: next.id, expiresAt: next.expiresAt, factor: 'email' } };
    }

    const user = await this.finish(sid, id, current);

    return { user };
  }

  private async verifyToken(idToken: string, audience: string, nonce: string) {
    let payload: TokenPayload | undefined;

    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience });

      payload = ticket.getPayload();
    } catch {
      throw new AuthHttpError(401, 'google_token_invalid');
    }

    if (
      !payload ||
      !['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss) ||
      payload.nonce !== nonce ||
      !payload.sub ||
      !payload.email ||
      payload.email_verified !== true ||
      !payload.exp ||
      payload.exp * 1000 <= Date.now()
    ) {
      throw new AuthHttpError(401, 'google_token_invalid');
    }

    return payload;
  }

  private async finish(sid: string, id: string, current?: Express.User, code?: string) {
    // Email lock precedes every identity lock, including local email verification.
    return this.database.transaction(async (tx) => {
      const [candidate] = await tx.select().from(flows).where(eq(flows.id, id));

      if (
        !candidate?.data.subject ||
        !candidate.data.issuer ||
        !candidate.data.providerEmail ||
        !['google_login', 'google_link', 'google_reauth'].includes(candidate.purpose)
      ) {
        throw unavailable();
      }

      const { issuer, subject, providerEmail: email } = candidate.data;

      // A provider subject can race across sessions with different provider emails.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${issuer}:${subject}`}, 1))`);

      await lockEmail(tx, email);

      let [linked] = await tx
        .select()
        .from(federatedIdentities)
        .where(and(eq(federatedIdentities.issuer, issuer), eq(federatedIdentities.subject, subject)));
      let user: User | undefined;

      if (candidate.purpose === 'google_login') {
        const loginUser = await googleLoginUser(tx, email, linked);

        user = loginUser;
      } else {
        const active = requireFull(current);

        if (candidate.purpose === 'google_link') {
          requireFresh(active, this.config);
        }

        const activeUser = await lockIdentity(tx, sid, active);

        requireMatchingIdentity(candidate, activeUser, linked);
        user = activeUser;
      }

      const flow = await this.proofs.locked(tx, sid, id, candidate.purpose);

      if (code !== undefined) {
        this.proofs.code(flow, code);
      } else if (flow.codeHash) {
        throw unavailable();
      }

      if (!user) {
        const result5 = await tx
          .insert(users)
          .values({ id: randomUUID(), email, emailVerifiedAt: new Date() })
          .returning();

        [user] = result5;
      } else if (!user.emailVerifiedAt) {
        // A Google owner must not inherit access planted by an unverified signup.
        await tx.update(credentials).set({ revokedAt: new Date() }).where(eq(credentials.userId, user.id));

        await tx
          .update(users)
          .set({ email, emailVerifiedAt: new Date(), passwordHash: null })
          .where(eq(users.id, user.id));

        const result6 = await invalidate(tx, user.id);

        user = result6;
      }

      if (!linked) {
        const result7 = await tx
          .insert(federatedIdentities)
          .values({ id: randomUUID(), userId: user.id, issuer, subject })
          .returning();

        [linked] = result7;
      } else if (linked.revokedAt) {
        await tx.update(federatedIdentities).set({ revokedAt: null }).where(eq(federatedIdentities.id, linked.id));
      }

      // Invalidating an unverified identity also consumes its old flows; this login flow is still anonymous.
      await this.proofs.consume(tx, flow);

      return { ...principal(user, 'google', linked.id), ...(code !== undefined && { secondFactor: 'email' as const }) };
    });
  }
}

async function googleLoginUser(
  tx: Transaction,
  email: string,
  linked: typeof federatedIdentities.$inferSelect | undefined,
) {
  let user: User | undefined;

  if (linked) {
    // A revoked link never becomes anonymous account-merge authority.
    if (linked.revokedAt) {
      throw new HttpError(409, 'google_link_required');
    }

    const [found] = await tx.select().from(users).where(eq(users.id, linked.userId)).for('update');

    user = found;
  } else {
    const [found] = await tx
      .select()
      .from(users)
      .where(and(eq(users.email, email), isNotNull(users.emailVerifiedAt)))
      .for('update');

    user = found;

    if (!user) {
      const [unverified] = await tx
        .select()
        .from(users)
        .where(and(eq(users.email, email), isNull(users.emailVerifiedAt)))
        .orderBy(users.createdAt)
        .for('update');

      user = unverified;
    }
  }

  return user;
}

function requireMatchingIdentity(
  candidate: Flow,
  user: User,
  linked: typeof federatedIdentities.$inferSelect | undefined,
) {
  if (
    candidate.userId !== user.id ||
    candidate.authVersion !== user.authVersion ||
    (linked && linked.userId !== user.id)
  ) {
    throw new HttpError(409, 'google_identity_in_use');
  }

  if (candidate.purpose === 'google_reauth' && (!linked || linked.revokedAt)) {
    throw unavailable();
  }
}

function isGoogleFlow(flow: Flow): boolean {
  return purposes.some((purpose) => purpose === flow.purpose);
}

function googleIntent(purpose: Flow['purpose']): GoogleIntent {
  if (purpose === 'google_link') {
    return 'link';
  }

  return purpose === 'google_reauth' ? 'reauth' : 'login';
}

function googleSuccess(intent: GoogleIntent): string {
  return ({ login: '/home', link: '/google/manage', reauth: '/security' } as const)[intent];
}

function failedRedirect(destination: GoogleDestination, intent: GoogleIntent, result: 'cancelled' | 'failed') {
  const query = new URLSearchParams({ googleResult: result });

  if (destination.returnTo) {
    query.set('returnTo', destination.returnTo);
  }

  return `${googlePage(destination, googleRetry(intent, destination))}?${query}`;
}
