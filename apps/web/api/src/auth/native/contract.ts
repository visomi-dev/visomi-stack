import { defineRoute } from '@visomi-stack/web-backend-shared';
import { z } from 'zod';

import { commonErrors, csrfSecurity, mutationDescription, sessionSchema } from '../shared/contracts';

import { nativeAppIdPattern } from './config';

const proofPattern = /^[A-Za-z0-9_-]{43}$/;
const invalidExchange = 'native_exchange_invalid';
const authorizeBody = z.strictObject({
  app: z.string().regex(nativeAppIdPattern),
  redirect: z.string().min(1).max(2048),
  challenge: z.string().regex(proofPattern),
  state: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
});
const nativeMutation = { method: 'post' as const, tags: ['native'], security: csrfSecurity };

export const nativeContracts = {
  validate: defineRoute({
    ...nativeMutation,
    path: '/native/validate',
    operationId: 'native_validate',
    summary: 'Validate a native sign-in request',
    description: mutationDescription,
    request: z.object({ body: authorizeBody }),
    responses: {
      ...commonErrors,
      200: {
        description: 'Registered app display name for the confirmation page.',
        content: { 'application/json': { schema: z.object({ name: z.string() }) } },
      },
    },
  }),
  authorize: defineRoute({
    ...nativeMutation,
    path: '/native/authorize',
    operationId: 'native_authorize',
    summary: 'Authorize a native sign-in',
    description: `${mutationDescription} Requires a full session with recent proof and explicit confirmation.`,
    request: z.object({ body: authorizeBody }),
    responses: {
      ...commonErrors,
      200: {
        description: 'Registered return URL carrying the one-time code and client state.',
        content: { 'application/json': { schema: z.object({ url: z.string() }) } },
      },
    },
  }),
  exchange: defineRoute({
    ...nativeMutation,
    path: '/native/exchange',
    operationId: 'native_exchange',
    summary: 'Exchange a native sign-in code for a new session',
    description: `${mutationDescription} Use a separate, anonymous cookie jar. X-Client-Platform is optional.`,
    validationErrors: { [invalidExchange]: { status: 401, code: invalidExchange } },
    request: z.object({
      headers: z.object({ 'x-client-platform': z.string().optional() }),
      body: z.strictObject(
        {
          app: z.string(invalidExchange).regex(nativeAppIdPattern, invalidExchange),
          redirect: z.string(invalidExchange).min(1, invalidExchange).max(2048, invalidExchange),
          code: z.string(invalidExchange).regex(proofPattern, invalidExchange),
          verifier: z.string(invalidExchange).regex(/^[A-Za-z0-9._~-]{43,128}$/, invalidExchange),
        },
        invalidExchange,
      ),
    }),
    responses: {
      ...commonErrors,
      401: { ...commonErrors[401], description: 'The native exchange could not be verified.' },
      200: {
        description: 'A newly established session in the native client cookie jar.',
        content: { 'application/json': { schema: sessionSchema } },
      },
    },
  }),
};

export type NativeAuthorization = z.output<typeof authorizeBody>;
export type NativeExchange = z.output<typeof nativeContracts.exchange.request>['body'];
