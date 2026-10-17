/**
 * TASK-108z · prod operator ruling R10 (2026-10-17): no Telegram bot token
 * reaches Loki.
 *
 * Alertmanager logs a failed Telegram send with its request URL, and the
 * Telegram client puts the token in that URL. One retried page did exactly
 * that on prod, and Alloy shipped the line to Loki. `config/alloy.alloy` now
 * masks the token before anything else reads the line.
 *
 * The test runs the real Alloy, at the version prod runs, over the repository's
 * own `loki.process "jeiger"` block: a file source feeds it, and its output goes
 * to `loki.echo` instead of `loki.write`. So it proves the expressions as Alloy
 * unescapes them and as RE2 matches them, not as JavaScript would. The token is
 * synthetic: a bot id and 35 characters of a single letter.
 *
 * Skipped where Docker is not running; CI's runners have it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const repo = resolve(import.meta.dirname, '../../../..');

/** The image prod runs (`01-install.sh` logs "alloy v1.19.2", 2026-10-17). */
const ALLOY = 'grafana/alloy:v1.19.2';

const hasDocker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;

/** A made-up token of the real shape: an 8–10 digit bot id, a colon, 35 characters. */
const BOT_ID = '123456789';
const SECRET = 'A'.repeat(35);
const TOKEN = `${BOT_ID}:${SECRET}`;

/**
 * A URL token that is NOT of the bare shape (a short id, a short secret), so
 * only the URL stage can mask it: without this line, the bare-shape stage
 * would mask the URL token too and hide a broken URL stage.
 */
const ODD_SECRET = 'oddshaped-B'.repeat(2);

/** The repository's `loki.process "jeiger"` block, writing to `loki.echo`. */
function pipeline(): string {
  const config = readFileSync(join(repo, 'infra/observability/config/alloy.alloy'), 'utf8');
  const start = config.indexOf('loki.process "jeiger" {');
  const end = config.indexOf('\n}\n', start) + 3;
  expect(start).toBeGreaterThanOrEqual(0);
  const block = config.slice(start, end);
  expect(block).toContain('forward_to = [loki.write.default.receiver]');
  return [
    'local.file_match "in" {',
    '  path_targets = [{"__path__" = "/work/in.log"}]',
    '}',
    'loki.source.file "in" {',
    '  targets    = local.file_match.in.targets',
    '  forward_to = [loki.process.jeiger.receiver]',
    '}',
    block.replace('loki.write.default.receiver', 'loki.echo.out.receiver'),
    'loki.echo "out" { }',
    '',
  ].join('\n');
}

const LINES = [
  // Alertmanager's own shape (logfmt), the one prod logged.
  `level=WARN msg="Notify attempt failed" integration=telegram[0] err="telebot: Post \\"https://api.telegram.org/bot${TOKEN}/sendMessage\\": read: connection reset by peer"`,
  // pino's shape (JSON), so the JSON stages still read a masked line.
  `{"level":50,"time":1792245000000,"msg":"GET https://api.telegram.org/bot${TOKEN}/getMe failed"}`,
  // A token of another shape, in a URL.
  `GET https://api.telegram.org/bot42:${ODD_SECRET}/getUpdates failed`,
  // The bare token, printed by something that is not a URL.
  `token loaded: ${TOKEN} (bot ${BOT_ID})`,
  // Left alone: a short id:value pair, and a URL with no token.
  'ratio 12:34 queue=indexer see https://api.telegram.org/',
];

/**
 * Runs Alloy until `loki.echo` has printed every line, or a minute passes. The
 * echo output is Alloy's own log, so the lines are read from it.
 */
async function runAlloy(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'alloy-redaction-'));
  writeFileSync(join(dir, 'config.alloy'), pipeline());
  writeFileSync(join(dir, 'in.log'), `${LINES.join('\n')}\n`);
  chmodSync(dir, 0o755);
  const name = `alloy-redaction-${String(process.pid)}`;
  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--quiet',
      '--name',
      name,
      '-v',
      `${dir}:/work:ro`,
      ALLOY,
      'run',
      '--storage.path=/tmp/alloy',
      '/work/config.alloy',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  try {
    await new Promise<void>((done) => {
      const timer = setTimeout(done, 60_000);
      const finish = (): void => {
        clearTimeout(timer);
        done();
      };
      const append = (chunk: Buffer): void => {
        out += chunk.toString();
        const echoed = out.split('\n').filter((line) => line.includes(ECHO)).length;
        if (echoed >= LINES.length) finish();
      };
      child.stdout.on('data', append);
      child.stderr.on('data', append);
      child.on('exit', finish);
    });
  } finally {
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
  }
  return out;
}

/** How `loki.echo` marks the entries it prints in Alloy's log. */
const ECHO = 'component_id=loki.echo.out';

describe.skipIf(!hasDocker)('Alloy masks Telegram bot tokens before Loki (R10)', () => {
  it('replaces the token in a URL and in bare form, and leaves everything else', async () => {
    const out = await runAlloy();
    const echoed = out.split('\n').filter((line) => line.includes(ECHO));

    expect(echoed, out).toHaveLength(LINES.length);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(ODD_SECRET);
    expect(echoed.filter((l) => l.includes('api.telegram.org/bot<redacted>/'))).toHaveLength(3);
    expect(echoed.some((l) => l.includes('token loaded: <redacted> (bot 123456789)'))).toBe(true);
    expect(
      echoed.some((l) => l.includes('ratio 12:34 queue=indexer see https://api.telegram.org/')),
    ).toBe(true);
    // The JSON stages still read the masked pino line: `level` became a label.
    expect(echoed.some((l) => l.includes('getMe') && l.includes('level=\\"error\\"'))).toBe(true);
  }, 180_000);
});
