import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import type { RequestHandler, Response } from 'express';
import helmet from 'helmet';

const nonceSource = (_request: unknown, response: ServerResponse) =>
  `'nonce-${(response as Response).locals['cspNonce']}'`;

export function securityHeaders(
  options: {
    production?: boolean;
    nonce?: boolean;
    isolated?: boolean;
    google?: boolean;
    wasm?: boolean;
    singleOrigin?: boolean;
  } = {},
): RequestHandler {
  const isolated = isolatedPolicy(options.singleOrigin, options.isolated, options.google);
  const production = options.production ?? process.env['NODE_ENV'] === 'production';
  const sources = ["'self'", ...(options.nonce ? [nonceSource] : [])];
  const headers = helmet({
    contentSecurityPolicy: {
      useDefaults: !isolated,
      directives: {
        ...(isolated
          ? {
              defaultSrc: ["'none'"],
              baseUri: ["'none'"],
              connectSrc: ["'self'"],
              fontSrc: ["'self'"],
              formAction: ["'self'"],
              frameAncestors: ["'none'"],
              frameSrc: ["'none'"],
              imgSrc: ["'self'", 'data:', ...(options.wasm ? ['blob:'] : [])],
              objectSrc: ["'none'"],
              manifestSrc: ["'self'"],
              workerSrc: ["'self'"],
            }
          : {}),
        styleSrc: [...sources, ...(options.google ? ['https://accounts.google.com/gsi/style'] : [])],
        scriptSrc: [
          ...sources,
          ...(options.wasm ? ["'wasm-unsafe-eval'"] : []),
          ...(options.google ? ['https://accounts.google.com/gsi/client'] : []),
        ],
        ...(options.google
          ? {
              connectSrc: ["'self'", 'https://accounts.google.com/gsi/'],
              frameSrc: ["'self'", 'https://accounts.google.com/gsi/'],
            }
          : {}),
        upgradeInsecureRequests: production ? [] : null,
      },
    },
    // HTTPS policy must not pin local HTTP development or unrelated subdomains.
    strictTransportSecurity: production ? { maxAge: 31536000, includeSubDomains: false } : false,
    ...(options.google
      ? {
          crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' as const },
          // GIS checks the embedding origin; never disclose a document's path or query.
          referrerPolicy: { policy: 'strict-origin' as const },
        }
      : {}),
  });

  return (request, response, next) => {
    if (options.nonce) {
      response.locals['cspNonce'] = randomBytes(32).toString('base64');
    }

    headers(request, response, next);
  };
}

function isolatedPolicy(single?: boolean, isolated?: boolean, google?: boolean): boolean | undefined {
  if (single && google) {
    throw new Error('Third-party CSP sources require split mode');
  }

  return single ? true : isolated;
}
