/**
 * R3 (prod operator, 2026-10-17; PRD §12 q211) · smoke's admin login answers a
 * second-factor challenge.
 *
 * `security.mfa_required_for_internal_roles` stays true, so in production the
 * smoke admin's `POST /auth/login` answers `{mfaRequired: true, mfaToken, …}`
 * (`MfaChallengeResponseSchema`), and smoke completes it at
 * `POST /auth/mfa/verify` with `{mfaToken, method: "totp", code}`
 * (`mfa.controller.ts`). The code comes from `SMOKE_ADMIN_TOTP_SECRET`.
 *
 * The helpers are the real ones, pulled out of smoke.sh and run by bash, as
 * `release-workflow.test.ts` runs `http_code`:
 *
 *  - RFC 6238's SHA1 vectors (Appendix B), truncated to the server's 6 digits;
 *  - the server's own verifier (`otpauth` with `TOTP_PARAMETERS`) accepting the
 *    shell's code at a fixed time, at delta 0;
 *  - the flow against an HTTP stub that checks the code with that verifier:
 *    a match gives a session, a refused step is retried once at the next step,
 *    an unset secret fails out loud;
 *  - the secret never reaching stdout or stderr, and never a command line.
 */

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { Secret, TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TOTP_PARAMETERS } from '../../src/modules/identity/identity.constants.js';

const repo = resolve(import.meta.dirname, '../../../..');
const smoke = readFileSync(join(repo, 'infra/release/smoke.sh'), 'utf8');
const deployYml = readFileSync(join(repo, '.github/workflows/deploy.yml'), 'utf8');

function helper(name: string): string {
  const found = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, 'mu').exec(smoke)?.[0];
  if (found === undefined) throw new Error(`smoke.sh has no ${name}()`);
  return found;
}

const HELPERS = ['http_code', 'http', 'expect', 'totp_code', 'mfa_verify', 'admin_mfa']
  .map(helper)
  .join('\n');

// Asked through bash, which is what runs the helpers: on a workstation where
// `python3` is only a shim on bash's PATH, a direct spawn would not find it.
const hasTools =
  spawnSync('bash', ['-c', 'python3 -c "" && jq --version && curl --version'], {
    encoding: 'utf8',
  }).status === 0;

/** RFC 6238 Appendix B's ASCII seed, as the base32 an authenticator is given. */
const RFC_SECRET = Secret.fromLatin1('12345678901234567890').base32;

function bash(
  script: string,
  env: Record<string, string | undefined>,
): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    // On stdin, so nothing in the helpers is re-quoted on its way in.
    const child = spawn('bash', [], { env: { ...process.env, ...env } });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.on('close', (code) => done({ code, out }));
    child.stdin.end(script);
  });
}

const codeAt = (secret: string, at: number) =>
  bash(`${helper('totp_code')}\ntotp_code\n`, {
    SMOKE_ADMIN_TOTP_SECRET: secret,
    SMOKE_TOTP_AT: String(at),
  });

describe.skipIf(!hasTools)('totp_code', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('RFC 6238 SHA1 at %i is %s (the 8-digit vector, last 6 digits)', async (at, want) => {
    const r = await codeAt(RFC_SECRET, at);
    expect(r.out.trim()).toBe(want);
  });

  it("is the code the server's own verifier accepts, at delta 0", async () => {
    expect(TOTP_PARAMETERS).toEqual({ algorithm: 'SHA1', digits: 6, period: 30, window: 1 });
    const secret = new Secret({ size: 20 }).base32;
    const at = 1_792_210_000;
    const r = await codeAt(secret, at);
    const server = new TOTP({ secret: Secret.fromBase32(secret), ...TOTP_PARAMETERS });
    expect(r.out.trim()).toBe(server.generate({ timestamp: at * 1000 }));
    expect(
      TOTP.validate({
        token: r.out.trim(),
        secret: Secret.fromBase32(secret),
        algorithm: TOTP_PARAMETERS.algorithm,
        digits: TOTP_PARAMETERS.digits,
        period: TOTP_PARAMETERS.period,
        window: TOTP_PARAMETERS.window,
        timestamp: at * 1000,
      }),
    ).toBe(0);
  });

  it('accepts the secret lower-case and grouped in fours, as an enrolment screen shows it', async () => {
    const grouped = RFC_SECRET.toLowerCase().replaceAll(/(.{4})/gu, '$1 ');
    expect((await codeAt(grouped, 59)).out.trim()).toBe('287082');
  });
});

describe.skipIf(!hasTools)('the admin login with a second factor', () => {
  let server: Server;
  let api = '';
  const secret = new Secret({ size: 20 }).base32;
  const verifies: { mfaToken: string; method: string; code: string }[] = [];
  let refuseFirst = 0;

  beforeAll(async () => {
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        if (request.url !== '/api/v1/auth/mfa/verify') {
          response.writeHead(404).end();
          return;
        }
        const parsed = JSON.parse(body) as { mfaToken: string; method: string; code: string };
        verifies.push(parsed);
        const valid =
          parsed.mfaToken === 'challenge-token-0123456789' &&
          parsed.method === 'totp' &&
          TOTP.validate({
            token: parsed.code,
            secret: Secret.fromBase32(secret),
            algorithm: TOTP_PARAMETERS.algorithm,
            digits: TOTP_PARAMETERS.digits,
            period: TOTP_PARAMETERS.period,
            window: TOTP_PARAMETERS.window,
            // The script computes its code in a python subprocess, on the
            // machine's clock; verify on that clock, not on this process's
            // `Date`, which TASK-165's clock-shift runs move (clock-shift run
            // 40182749882: "That code did not match").
            timestamp: performance.timeOrigin + performance.now(),
          }) !== null;
        if (!valid || refuseFirst > 0) {
          refuseFirst = Math.max(0, refuseFirst - 1);
          response.writeHead(401, { 'Content-Type': 'application/json' });
          response.end('{"message":"That code did not match."}');
          return;
        }
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('{"tokens":{"accessToken":"admin-session"},"user":{"id":"u-1"}}');
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    api = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1`;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  /** `admin_mfa` after a login that answered a challenge, as smoke.sh runs it. */
  async function completeChallenge(env: Record<string, string | undefined>) {
    const dir = mkdtempSync(join(tmpdir(), 'smoke-totp-'));
    writeFileSync(
      join(dir, 'body'),
      JSON.stringify({
        mfaRequired: true,
        mfaToken: 'challenge-token-0123456789',
        expiresAt: '2026-10-17T07:00:00.000Z',
        methods: ['totp'],
        attemptsRemaining: 5,
      }),
    );
    const script = [
      'set -uo pipefail',
      'PASSED=0; FAILED=0; LAST_OK=1',
      'pass() { PASSED=$((PASSED + 1)); LAST_OK=1; echo "PASS $1"; }',
      'fail() { FAILED=$((FAILED + 1)); LAST_OK=0; echo "FAIL $1"; }',
      'detail() { echo "detail $*"; }',
      HELPERS,
      `api='${api}'`,
      'admin_mfa',
      'echo "LAST_OK=$LAST_OK"',
      'jq -r ".tokens.accessToken // empty" "$TMP/body"',
      '',
    ].join('\n');
    try {
      return await bash(script, { TMP: dir, ...env });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('answers the challenge with the current code and ends with a session', async () => {
    verifies.length = 0;
    const r = await completeChallenge({ SMOKE_ADMIN_TOTP_SECRET: secret });
    expect(r.out).toContain('PASS POST /auth/mfa/verify (admin, totp) → 200');
    expect(r.out).toContain('LAST_OK=1');
    expect(r.out.trim().split('\n').at(-1)).toBe('admin-session');
    expect(verifies).toHaveLength(1);
    expect(verifies[0]).toMatchObject({ mfaToken: 'challenge-token-0123456789', method: 'totp' });
    expect(r.out).not.toContain(secret);
  });

  it('a refused step is answered once more at the next step', async () => {
    verifies.length = 0;
    refuseFirst = 1;
    const r = await completeChallenge({ SMOKE_ADMIN_TOTP_SECRET: secret, SMOKE_TOTP_WAIT: '0' });
    expect(verifies).toHaveLength(2);
    expect(r.out).toContain('detail the code was refused; waiting for the next 30-second step');
    expect(r.out).toContain('PASS POST /auth/mfa/verify (admin, totp) → 200');
    expect(r.out).not.toContain(secret);
  });

  it('fails, out loud, when a challenge arrives and the secret is unset', async () => {
    verifies.length = 0;
    const r = await completeChallenge({ SMOKE_ADMIN_TOTP_SECRET: undefined });
    expect(r.out).toContain(
      'FAIL   the admin login answered a second-factor challenge and SMOKE_ADMIN_TOTP_SECRET is unset',
    );
    expect(r.out).toContain('LAST_OK=0');
    expect(verifies).toEqual([]);
  });

  it('fails when the code is wrong twice (a wrong secret)', async () => {
    verifies.length = 0;
    const r = await completeChallenge({
      SMOKE_ADMIN_TOTP_SECRET: new Secret({ size: 20 }).base32,
      SMOKE_TOTP_WAIT: '0',
    });
    expect(verifies).toHaveLength(2);
    expect(r.out).toContain('FAIL POST /auth/mfa/verify (admin, totp) → 401, expected 200');
    expect(r.out).toContain('LAST_OK=0');
  });
});

describe('the secret stays out of argv, logs and the workflow', () => {
  it('is named only where python reads it from the environment, and in the unset check', () => {
    const uses = smoke
      .split('\n')
      .filter((line) => line.includes('SMOKE_ADMIN_TOTP_SECRET') && !/^\s*#/u.test(line))
      .map((line) => line.trim());
    expect(uses).toEqual([
      'secret = "".join(os.environ["SMOKE_ADMIN_TOTP_SECRET"].split()).upper()',
      'if [[ -z ${SMOKE_ADMIN_TOTP_SECRET-} ]]; then',
      "fail '  the admin login answered a second-factor challenge and SMOKE_ADMIN_TOTP_SECRET is unset (PRD §12 q211)'",
    ]);
    expect(smoke).not.toMatch(/^\s*set -[a-z]*x/mu);
  });

  it('reaches the smoke run of deploy.yml as an environment secret', () => {
    // One run since the owner's 2026-10-31 ruling retired the staging stage (f48054da).
    expect(
      deployYml.match(/SMOKE_ADMIN_TOTP_SECRET: \$\{\{ secrets\.SMOKE_ADMIN_TOTP_SECRET \}\}/gu),
    ).toHaveLength(1);
  });
});
