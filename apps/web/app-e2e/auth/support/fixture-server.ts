import { appendFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';

import { SMTPServer } from 'smtp-server';
import { syntheticJaegerTrace } from '@visomi-stack/dev-testing/jaeger';

const directory = '/fixture';
const authorization = `Basic ${Buffer.from('gateway:synthetic-auth-ui-receiver').toString('base64')}`;

function dashboardTrace(operation: string) {
  const trace = syntheticJaegerTrace(operation);

  if (operation === 'http.request') {
    const [scope] = trace.result.resourceSpans[0].scopeSpans;
    const [, rejected] = scope.spans;
    const missingOperations = ['api.unmatched', 'api.unmatched', 'site.page', 'site.page'];

    scope.spans.push(
      ...missingOperations.map((name, index) => ({
        ...rejected,
        traceId: String(index + 1).repeat(32),
        attributes: [
          { key: 'operation', value: { stringValue: name } },
          { key: 'outcome', value: { stringValue: 'rejected' } },
          { key: 'error.category', value: { stringValue: 'not_found' } },
        ],
      })),
    );
  }

  return trace;
}

const smtp = new SMTPServer({
  logger: false,
  disabledCommands: ['AUTH', 'STARTTLS'],
  onData(stream, session, callback) {
    let raw = '';

    stream.on('data', (chunk) => {
      raw += String(chunk);
    });
    stream.on('end', () => {
      void appendFile(
        join(directory, 'mailbox.jsonl'),
        `${JSON.stringify({ to: session.envelope.rcptTo[0].address, raw })}\n`,
      )
        .then(() => callback())
        .catch(() => callback(new Error('synthetic_mail_unavailable')));
    });
  },
});

let recorded = false;

const receiveTrace = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
  if (request.url !== '/v1/traces' || request.headers.authorization !== authorization) {
    request.resume();
    response.writeHead(401).end();

    return;
  }

  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  if (!recorded && Buffer.concat(chunks).includes('http.request')) {
    await writeFile(join(directory, 'otlp-http-span.txt'), 'http.request');

    recorded = true;
  }

  response.writeHead(200, { 'content-type': 'application/x-protobuf' }).end();
};

const otlp = createServer((request, response) => {
  const query = new URL(request.url!, 'http://127.0.0.1');

  if (query.pathname === '/api/v3/traces') {
    const operation = query.searchParams.get('query.operationName');

    if (operation === 'http.request' || operation === 'frontend.flow') {
      response.end(JSON.stringify(dashboardTrace(operation)));
    } else {
      response.writeHead(404).end(JSON.stringify({ error: { message: 'No traces found' } }));
    }

    return;
  }

  receiveTrace(request, response).catch(() => response.destroy());
});

smtp.listen(2525, '0.0.0.0');
otlp.listen(4318, '0.0.0.0');
