/**
 * The `--api-url` mode of the scripts that talk to `api-core` (prod operator
 * ruling R5, 2026-10-17).
 *
 * `pilot-date-events.sh`, `phase-flags.sh` (behind `phase4-flags.sh` and
 * `phase5-flags.sh`) and `flag-rollout.sh` need `node` and the built
 * `@jeiger/contracts`, and no cluster node has Node. So the staging pilots run
 * from a workstation, through an `ssh -L` tunnel to a port-forward that brick
 * opens on jeiger-1. In that mode a script must:
 *
 *  - reach `api-core` at the URL it was given, and never run `kubectl`;
 *  - accept only a loopback URL, the local end of a tunnel;
 *  - refuse production until prod has an admin path (R2, R3);
 *  - in `phase-flags.sh`, refuse `--smoke-tag` without a `SMOKE_COMMAND`,
 *    because `smoke.sh` port-forwards to every deployable and cannot run here.
 *
 * Each script is run for real by bash. `api-core` is a Node HTTP server that
 * refuses every sign-in, and `kubectl` is a stub on PATH that records a call.
 * The script then stops at its first sign-in, having shown where it went.
 */

import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const repo = resolve(import.meta.dirname, '../../../..');
const release = (name: string): string => join(repo, 'infra/release', name);

let server: Server;
let base = '';
const seen: string[] = [];
let bin = '';
const KUBECTL_CALLED = (): string => join(bin, 'kubectl-called');

beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push(`${request.method ?? '?'} ${request.url ?? '?'}`);
    response.writeHead(401, { 'Content-Type': 'application/json' });
    response.end('{"message":"Invalid credentials"}');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  bin = mkdtempSync(join(tmpdir(), 'api-url-'));
  const stub = join(bin, 'kubectl');
  writeFileSync(
    stub,
    `#!/usr/bin/env bash\necho "$@" >> "${KUBECTL_CALLED().replaceAll('\\', '/')}"\nexit 1\n`,
  );
  chmodSync(stub, 0o755);
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(bin, { recursive: true, force: true });
});

function run(
  script: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn('bash', [release(script), ...args], {
      env: {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}`,
        SMOKE_ADMIN_EMAIL: 'staging-super_admin@example.test',
        SMOKE_ADMIN_PASSWORD: 'not-a-real-password',
        ...env,
      },
    });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.on('close', (code) => done({ code, out }));
  });
}

const SCRIPTS = [
  ['pilot-date-events.sh', ['--show']],
  ['flag-rollout.sh', ['--flag', 'masonry_home_v2', '--show']],
  ['phase4-flags.sh', ['--show']],
] as const;

describe('--api-url', () => {
  it.each(SCRIPTS)(
    '%s reaches api-core at the URL and never runs kubectl',
    async (script, extra) => {
      seen.length = 0;
      rmSync(KUBECTL_CALLED(), { force: true });
      const r = await run(script, ['--environment', 'staging', '--api-url', base, ...extra]);

      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toMatch(/could not sign in as staging-super_admin@example\.test/u);
      expect(seen).toContain('POST /api/v1/auth/login');
      expect(existsSync(KUBECTL_CALLED()), 'kubectl was called').toBe(false);
    },
    60_000,
  );

  it.each(SCRIPTS)(
    '%s refuses production in this mode, before any request',
    async (script, extra) => {
      seen.length = 0;
      const r = await run(script, ['--environment', 'prod', '--api-url', base, ...extra]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain('--api-url refuses --environment prod');
      expect(seen).toEqual([]);
    },
    60_000,
  );

  it.each([
    'http://jeiger-1:13001',
    'http://0.0.0.0:13001',
    'http://localhost:13001',
    'https://127.0.0.1:13001',
    'http://127.0.0.1:13001/api/v1',
  ])(
    'refuses %s: only the loopback end of a tunnel',
    async (url) => {
      const r = await run('pilot-date-events.sh', ['--environment', 'staging', '--api-url', url]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain('--api-url must be http://127.0.0.1:<port>');
    },
    60_000,
  );

  it('phase-flags refuses --smoke-tag without SMOKE_COMMAND, before any request', async () => {
    seen.length = 0;
    const r = await run('phase4-flags.sh', [
      '--environment',
      'staging',
      '--api-url',
      base,
      '--wave',
      'b',
      '--enable',
      '--smoke-tag',
      'v0.6.0',
    ]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('--api-url with --smoke-tag needs SMOKE_COMMAND');
    expect(seen).toEqual([]);
  }, 60_000);

  it('without --api-url, the scripts still port-forward with kubectl', async () => {
    rmSync(KUBECTL_CALLED(), { force: true });
    const r = await run('pilot-date-events.sh', ['--environment', 'staging', '--show']);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('port-forward to api-core in staging did not open');
    expect(existsSync(KUBECTL_CALLED())).toBe(true);
  }, 60_000);
});

/** Every shell script under `dir`, recursively. */
const scriptsDir = resolve(repo, 'infra');
const scripts = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? scripts(resolve(dir, entry.name))
      : entry.name.endsWith('.sh')
        ? [resolve(dir, entry.name)]
        : [],
  );

describe('a backgrounded port-forward (TASK-169)', () => {
  // `kubectl port-forward … >"$log" 2>&1 &` creates the log inside the
  // background job, so the first `sed` on it can run before it exists — and
  // under `set -e` that ends the script before it can say why. CI saw exactly
  // that (run 40158743559: "sed: can't read …/pf.log"). In smoke.sh it would
  // fail the smoke and roll a good release back. Every such forward creates
  // its log first.
  it('creates the log before the forward writes to it', () => {
    const missing: string[] = [];
    let forwards = 0;
    for (const file of scripts(scriptsDir)) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/u);
      lines.forEach((line, index) => {
        const forward = /^\s*kubectl port-forward .*>\s*("[^"]+")\s+2>&1\s+&\s*$/u.exec(line);
        if (forward === null) return;
        forwards += 1;
        const log = forward[1] ?? '';
        const before = lines.slice(Math.max(0, index - 6), index).join('\n');
        if (!before.includes(`: >${log}`)) missing.push(`${file}:${String(index + 1)} ${log}`);
      });
    }
    expect(forwards).toBeGreaterThanOrEqual(5);
    expect(missing).toEqual([]);
  });
});
