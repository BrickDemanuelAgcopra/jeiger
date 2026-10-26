/**
 * The log redaction paths are a security control, so they are tested as one:
 * a payload carrying every category of secret goes through a real pino logger
 * configured exactly as `LoggingModule` configures it, and the serialised line
 * is inspected.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { GAME_SERVICE_TOKEN_HEADER } from '@jeiger/contracts';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import {
  REDACT_CENSOR,
  REDACT_PATHS,
  SENSITIVE_QUERY_PARAMS,
  redactUrl,
} from '../src/logging/redaction.js';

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

  it('masks the game server service token (P58; found logged in clear at P94j)', () => {
    const line = serialise({
      req: { headers: { [GAME_SERVICE_TOKEN_HEADER]: 'svc-secret-0123456789' } },
    });
    expect(line).not.toContain('svc-secret-0123456789');
  });

  /*
   * A sweep rather than a list: every `x-jeiger-*` header the API, the
   * contracts or the game server names, whose name says it carries a
   * credential, must be masked. The service token was the one nobody added.
   */
  it('masks every x- credential header the code names', () => {
    // Widened from `x-jeiger-*` at TASK-109a2: `x-captcha-token` was read by
    // `CaptchaGuard` and logged in clear (ASVS 7.1.1).
    const roots = ['src', '../../packages/contracts/src', '../game/src'];
    const names = new Set<string>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts')) {
          for (const match of readFileSync(path, 'utf8').matchAll(/'(x-[a-z][a-z-]*)'/gu)) {
            if (match[1] !== undefined) names.add(match[1]);
          }
        }
      }
    };
    for (const root of roots) walk(root);

    // TASK-173: `pass` rather than `password`, so a guest pass is a credential too.
    const credentials = [...names].filter((name) => /token|key|secret|pass/u.test(name));
    expect(credentials).toContain(GAME_SERVICE_TOKEN_HEADER);
    expect(credentials).toContain('x-jeiger-guest-pass');
    for (const name of credentials) {
      expect(REDACT_PATHS, name).toContain(`req.headers["${name}"]`);
    }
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

  it('masks a provider credential and a webhook secret (P91c)', () => {
    const line = serialise({
      req: { body: { credential: 'zap-live-credential' } },
      res: {
        body: { secret: 'whsec_shown-once', endpoint: { url: 'https://hooks.example.com/' } },
      },
    });
    expect(line).not.toContain('zap-live-credential');
    expect(line).not.toContain('whsec_shown-once');
    expect(line).toContain('hooks.example.com');
  });

  it('masks a Canva token answer and the PKCE verifier (TASK-177, q1286)', () => {
    const line = serialise({
      req: {
        body: { code: 'canva-auth-code', state: 'the-state', code_verifier: 'pkce-verifier' },
      },
      res: {
        body: {
          access_token: 'canva-access',
          refresh_token: 'canva-refresh',
          expires_in: 14_400,
        },
      },
      canva: { codeVerifier: 'pkce-verifier-2', refreshToken: 'canva-refresh-2' },
    });
    for (const secret of [
      'canva-auth-code',
      'pkce-verifier',
      'canva-access',
      'canva-refresh',
      'pkce-verifier-2',
      'canva-refresh-2',
    ]) {
      expect(line).not.toContain(secret);
    }
    expect(line).toContain('14400');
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

/*
 * `req.url` — the leak `REDACT_PATHS` cannot reach, and the one this file missed.
 *
 * The test above passes because `req.query.password` IS redacted. What it does not
 * cover is that pino-http logs `req.url` as well, and a URL is one string: the
 * parsed copy read `[redacted]` while the raw copy two fields earlier carried
 * `?password=hunter2` in clear. Every request with a secret in its query string had
 * been landing in Loki intact.
 *
 * It was found by `infra/observability/02-verify.sh --redaction`, which sends a
 * known value through a real api-core and searches Loki for it — the check exists
 * precisely because "the paths are configured" and "the secret is not stored" are
 * different claims.
 */
describe('redactUrl', () => {
  it('leaves a URL with no query string exactly as it was', () => {
    expect(redactUrl('/api/v1/search')).toBe('/api/v1/search');
  });

  it('masks a sensitive parameter and keeps every other one', () => {
    expect(redactUrl('/api/v1/search?q=coffee&password=hunter2&limit=20')).toBe(
      `/api/v1/search?q=coffee&password=${REDACT_CENSOR}&limit=20`,
    );
  });

  it('masks every name REDACT_PATHS masks in req.query', () => {
    // The two must not be able to diverge: a name added to the list for `req.query`
    // has to hold here too, which is why both read the same constant.
    const names = REDACT_PATHS.filter((path) => path.startsWith('req.query.')).map((path) =>
      path.slice('req.query.'.length),
    );
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      expect(redactUrl(`/x?${name}=leaked-${name}`)).toBe(`/x?${name}=${REDACT_CENSOR}`);
    }
  });

  it('compares the key decoded, so a percent-escaped name does not slip past', () => {
    expect(redactUrl('/x?p%61ssword=hunter2')).toBe(`/x?p%61ssword=${REDACT_CENSOR}`);
    expect(redactUrl('/x?PASSWORD=hunter2')).toBe(`/x?PASSWORD=${REDACT_CENSOR}`);
    expect(redactUrl('/x?pass+word=hunter2')).toBe('/x?pass+word=hunter2');
  });

  it('does not throw on a malformed escape, and keeps the parameter', () => {
    // A caller controls this string, so a bad escape must never become a 500 in the
    // logger. `%ZZ` cannot decode to a sensitive name, so keeping it is correct.
    expect(() => redactUrl('/x?%ZZ=1')).not.toThrow();
    expect(redactUrl('/x?%ZZ=1')).toBe('/x?%ZZ=1');
  });

  it('handles a valueless parameter and an empty query', () => {
    expect(redactUrl('/x?flag')).toBe('/x?flag');
    expect(redactUrl('/x?')).toBe('/x?');
  });

  it('masks a repeated sensitive parameter every time it appears', () => {
    expect(redactUrl('/x?token=a&q=1&token=b')).toBe(
      `/x?token=${REDACT_CENSOR}&q=1&token=${REDACT_CENSOR}`,
    );
  });

  it('does not touch a sensitive name in the PATH, which is not a value', () => {
    // `/auth/password/reset` is a route, not a secret. Redacting it would make the
    // logs unreadable for the endpoints that matter most.
    expect(redactUrl('/api/v1/auth/password/reset?q=1')).toBe('/api/v1/auth/password/reset?q=1');
  });

  it('masks the invitation link token, `?t=` (P46 · CS-5)', () => {
    const token = 'Zr9vQ1m2Xk7bT0pL4wN8sH3cF6yJ5dA2eG1uR0iO9qK';
    const url = `/api/v1/i/3f2504e0-4f89-41d3-9a0c-0305e82c3301?t=${token}`;
    expect(redactUrl(url)).not.toContain(token);
    expect(redactUrl(url)).toBe(
      `/api/v1/i/3f2504e0-4f89-41d3-9a0c-0305e82c3301?t=${REDACT_CENSOR}`,
    );
    expect(serialise({ req: { query: { t: token } } })).not.toContain(token);
  });
});

describe('span query redaction', () => {
  it('names every log-redacted key, as written and lower-cased, for the OTel instrumentation', () => {
    expect(SENSITIVE_QUERY_PARAMS).toEqual(
      expect.arrayContaining(['t', 'token', 'inviteToken', 'invitetoken']),
    );
    expect(new Set(SENSITIVE_QUERY_PARAMS).size).toBe(SENSITIVE_QUERY_PARAMS.length);
  });
});
