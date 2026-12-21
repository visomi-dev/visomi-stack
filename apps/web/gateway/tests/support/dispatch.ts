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
) {
  const request = new IncomingMessage(new Socket()) as Request;
  const response = new ServerResponse(request);

  request.method = 'GET';
  request.url = path;
  request.headers = requestHeaders;
  request.rawHeaders = Object.entries(requestHeaders).flat();

  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    vi.spyOn(response, 'end').mockImplementation((chunk?: unknown) => {
      inspectHeaders?.(response.getHeaders());
      Object.defineProperty(response, 'writableFinished', { value: true });
      response.emit('finish');
      resolve({ status: response.statusCode, body: chunk ? JSON.parse(String(chunk)) : undefined });

      return response;
    });
    app(request, response as Response, reject);
  });
}
