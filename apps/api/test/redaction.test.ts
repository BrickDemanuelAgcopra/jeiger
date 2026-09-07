/**
 * The log redaction paths are a security control, so they are tested as one:
 * a payload carrying every category of secret goes through a real pino logger
 * configured exactly as `LoggingModule` configures it, and the serialised line
 * is inspected.
 */

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { REDACT_CENSOR, REDACT_PATHS } from '../src/logging/redaction.js';

/** Log `payload` through a pino configured like the app's, return the JSON line. */
function serialise(payload: Record<string, unknown>): string {
  let line = '';
  const logger = pino({ redact: { paths: [...REDACT_PATHS], censor: REDACT_CENSOR } }, {
    write: (chunk: string) => (line += chunk),
  } as unknown as pino.DestinationStream);
  logger.info(payload, 'test');
  return line;
}

describe('log redaction', () => {
  it('is accepted by pino (every path is well-formed)', () => {
    expect(() => serialise({})).not.toThrow();
  });

  it('declares no duplicate paths', () => {
    expect(new Set(REDACT_PATHS).size).toBe(REDACT_PATHS.length);
  });

  it('masks credentials in request headers but keeps the useful ones', () => {
    const line = serialise({
      req: {
        headers: {
          authorization: 'Bearer eyJhbGciOiJFZERTQSJ9.secret',
          cookie: 'jeiger_session=abc123',
          'user-agent': 'JEIGER/1.0 (iOS)',
          'content-type': 'application/json',
        },
      },
    });

    expect(line).not.toContain('eyJhbGciOiJFZERTQSJ9');
    expect(line).not.toContain('abc123');
    expect(line).toContain('JEIGER/1.0 (iOS)');
    expect(line).toContain('application/json');
  });

  it('masks PII in a request body', () => {
    const line = serialise({
      req: {
        body: {
          email: 'ada@example.com',
          phone: '+61400000000',
          password: 'hunter2',
          otp: '482913',
          displayName: 'Ada',
        },
      },
    });

    for (const secret of ['ada@example.com', '+61400000000', 'hunter2', '482913']) {
      expect(line).not.toContain(secret);
    }
    // Redaction must not be so broad that a log line stops being useful.
    expect(line).toContain('Ada');
  });

  it('masks card-shaped fields, which should never reach us at all', () => {
    const line = serialise({
      req: { body: { cardNumber: '4242424242424242', cvc: '737', iban: 'GB33BUKB20201555555555' } },
    });

    expect(line).not.toContain('4242424242424242');
    expect(line).not.toContain('GB33BUKB20201555555555');
    // The CVC is asserted on its field rather than by absence: pino stamps a
    // `pid` into every line, and a three-digit code is short enough to appear
    // inside one by chance — which made this a test that failed at random.
    const { req } = JSON.parse(line) as { req: { body: Record<string, string> } };
    expect(req.body.cvc).toBe(REDACT_CENSOR);
  });

  it('masks a secret at the top level of a log call, not only under req', () => {
    const line = serialise({ user: { email: 'ada@example.com' }, invite: { token: 'tok_live_1' } });

    expect(line).not.toContain('ada@example.com');
    expect(line).not.toContain('tok_live_1');
    expect(line).toContain(REDACT_CENSOR);
  });

  it('masks query-string and route-param secrets', () => {
    const line = serialise({
      req: { query: { token: 'invite_abc' }, params: { code: '000111' } },
    });

    expect(line).not.toContain('invite_abc');
    expect(line).not.toContain('000111');
  });
});
