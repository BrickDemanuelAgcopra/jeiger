/**
 * The request log line is what an error rate is counted from (PRD §NFR
 * "Observability … error rates", PDD §17), so its status code is tested through a
 * real `pino-http` over a real HTTP request, with the serialisers and redaction
 * `LoggingModule` installs.
 *
 * Until TASK-118 both serialisers re-ran pino's standard one on what
 * `pino-http` had already serialised: every line in prod and staging logged
 * `"statusCode":null`, and lost `remoteAddress`.
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import pino from 'pino';
import { pinoHttp } from 'pino-http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  redactedRequestSerializer,
  redactedResponseSerializer,
} from '../src/logging/logging.module.js';
import { REDACT_CENSOR, REDACT_PATHS, SENSITIVE_QUERY_PARAMS } from '../src/logging/redaction.js';

interface LoggedRequest {
  msg: string;
  req: {
    method: string;
    url: string;
    remoteAddress?: string;
    remotePort?: number;
    headers: Record<string, unknown>;
  };
  res: { statusCode: number | null; headers: Record<string, unknown> };
  /** The line as written, to search for a value that must not be anywhere in it. */
  raw: string;
}

const SECRET = 's3cr3t-value';
const PARAM = SENSITIVE_QUERY_PARAMS[0];

const lines: LoggedRequest[] = [];
let server: Server;
let base = '';

beforeAll(async () => {
  const logger = pino({ redact: { paths: [...REDACT_PATHS], censor: REDACT_CENSOR } }, {
    write: (chunk: string) => lines.push({ ...(JSON.parse(chunk) as LoggedRequest), raw: chunk }),
  } as unknown as pino.DestinationStream);
  const httpLogger = pinoHttp({
    logger,
    serializers: { req: redactedRequestSerializer, res: redactedResponseSerializer },
  });
  server = createServer((request, response) => {
    httpLogger(request, response);
    const path = (request.url ?? '').split('?')[0];
    if (path === '/ok') {
      response.statusCode = 200;
    } else if (path === '/down') {
      response.statusCode = 503;
    } else if (path === '/session') {
      response.statusCode = 200;
      response.setHeader('set-cookie', [
        `jeiger_at=${SECRET}-access; HttpOnly; Secure; SameSite=Lax`,
        `jeiger_rt=${SECRET}-refresh; HttpOnly; Secure; SameSite=Lax`,
      ]);
    } else if (path === '/redirect') {
      response.statusCode = 302;
      response.setHeader('location', `https://idp.example/cb?${PARAM}=${SECRET}&keep=1`);
    } else {
      response.statusCode = 404;
    }
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** Make one request and return the line pino-http logged for it. */
async function logged(path: string, headers: Record<string, string> = {}): Promise<LoggedRequest> {
  const before = lines.length;
  await fetch(`${base}${path}`, { redirect: 'manual', headers });
  await vi.waitFor(() => expect(lines.length).toBeGreaterThan(before));
  const line = lines[before];
  if (line === undefined) throw new Error('no log line');
  return line;
}

describe('the request log line (TASK-118)', () => {
  it('carries the status code a response was sent with', async () => {
    expect((await logged('/ok')).res.statusCode).toBe(200);
    expect((await logged('/missing')).res.statusCode).toBe(404);
    expect((await logged('/down')).res.statusCode).toBe(503);
  });

  it('still redacts a secret in the request URL', async () => {
    const line = await logged(`/ok?${PARAM}=${SECRET}&page=2`);
    expect(line.req.url).not.toContain(SECRET);
    expect(line.req.url).toContain('page=2');
    expect(line.req.url).toContain('/ok?');
  });

  it('still redacts a secret in a redirect location', async () => {
    const line = await logged('/redirect');
    expect(line.res.statusCode).toBe(302);
    const location = String(line.res.headers.location);
    expect(location).not.toContain(SECRET);
    expect(location).toContain('keep=1');
  });

  it('keeps the peer address, which only the raw socket has', async () => {
    const line = await logged('/ok');
    expect(line.req.remoteAddress).toBe('127.0.0.1');
    expect(line.req.remotePort).toEqual(expect.any(Number));
  });

  // TASK-118 puts `res.headers` back on every line (the double serialisation had
  // hidden it behind a copy), so the credentials a response sets are now in the
  // log path: REDACT_PATHS must hold them, on the real line (prod review of #101).
  it('censors the cookies a response sets, and the credentials a request sends', async () => {
    const line = await logged('/session', {
      cookie: `jeiger_at=${SECRET}-sent`,
      authorization: `Bearer ${SECRET}-bearer`,
    });
    expect(line.res.statusCode).toBe(200);
    expect(line.res.headers['set-cookie']).toBe(REDACT_CENSOR);
    expect(line.req.headers.cookie).toBe(REDACT_CENSOR);
    expect(line.req.headers.authorization).toBe(REDACT_CENSOR);
    expect(line.raw).not.toContain(SECRET);
  });
});
