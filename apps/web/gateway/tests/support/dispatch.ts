import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';

import type { Request, Response } from 'express';
import { vi } from 'vitest';

import type { createGatewayApp } from '../../src/app';

export function dispatch(
  app: ReturnType<typeof createGatewayApp>,
  path: string,
  inspectHeaders?: (headers: ReturnType<ServerResponse['getHeaders']>) => void,
  requestHeaders: Record<string, string> = {},
  method = 'GET',
) {
  const request = new IncomingMessage(new Socket()) as Request;
  const response = new ServerResponse(request);

  request.method = method;
  request.url = path;
  request.headers = requestHeaders;
  request.rawHeaders = Object.entries(requestHeaders).flat();

  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    vi.spyOn(response, 'end').mockImplementation((chunk?: unknown) => {
      inspectHeaders?.(response.getHeaders());
      Object.defineProperty(response, 'writableFinished', { value: true });
      response.emit('finish');
      const body =
        chunk && response.getHeader('content-type')?.toString().includes('application/json')
          ? JSON.parse(String(chunk))
          : chunk;

      resolve({ status: response.statusCode, body });

      return response;
    });
    app(request, response as Response, reject);
  });
}
