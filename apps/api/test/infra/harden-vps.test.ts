/**
 * TASK-108z · PDD §16 · `01-harden-vps.sh` step 4c.
 *
 * The provider's image shipped hourly cron jobs that drop the page cache and
 * trim the root filesystem. That is hygiene: an hourly cache drop empties the
 * page cache under every store, and an hourly trim adds I/O the weekly timer
 * already covers. Removed on 2026-10-15 while investigating the :17
 * etcd/Sentinel stalls (TASK-108z); the stalls persisted without them. A
 * rebuilt node must not regain them, so the
 * hardening script moves any such job out of cron.hourly / cron.daily, and
 * stops — moving nothing — on one whose schedule it cannot judge.
 *
 * The function runs here against a fixture tree, twice, with the script's own
 * text (extracted, as `data-deploy.test.ts` does) and stubbed log helpers.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const repo = resolve(import.meta.dirname, '../../../..');
const script = readFileSync(
  resolve(repo, 'infra/k8s/bootstrap/01-harden-vps.sh'),
  'utf8',
).replaceAll('\r\n', '\n');
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;

/** The text of one shell function, as the file defines it. */
function fn(source: string, name: string): string {
  const start = source.indexOf(`${name}() {`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('\n}\n', start) + 3);
}

interface Tree {
  root: string;
  etc: string;
  spool: string;
  dest: string;
}

/** An /etc shaped like the production nodes' on 2026-10-15, plus jobs that must stay. */
function fixture(): Tree {
  const root = mkdtempSync(join(tmpdir(), 'harden-'));
  const etc = join(root, 'etc');
  const spool = join(root, 'spool');
  const dest = join(root, 'root');
  for (const dir of ['cron.hourly', 'cron.daily', 'cron.weekly', 'cron.d']) {
    mkdirSync(join(etc, dir), { recursive: true });
  }
  mkdirSync(spool);
  mkdirSync(dest);
  const put = (path: string, body: string): void => writeFileSync(join(etc, path), body);
  // The two the provider's image shipped.
  put('cron.hourly/free', '#!/bin/sh\necho 1 > /proc/sys/vm/drop_caches\n');
  put('cron.hourly/fstrim', '#!/bin/sh\nfstrim /\n');
  // A daily trim is also more often than weekly.
  put('cron.daily/trim', '#!/bin/sh\n/sbin/fstrim --all\n');
  // These stay: unrelated jobs, a mention of the systemd timer, and a weekly trim.
  put('cron.hourly/.placeholder', '');
  put('cron.hourly/status', '#!/bin/sh\nsystemctl is-active fstrim.timer >/dev/null\n');
  put('cron.daily/logrotate', '#!/bin/sh\n/usr/sbin/logrotate /etc/logrotate.conf\n');
  put('cron.weekly/fstrim', '#!/bin/sh\nfstrim --all\n');
  put('cron.d/e2scrub_all', '30 3 * * 0 root test -e /run/systemd/system || e2scrub_all\n');
  put('crontab', '17 * * * * root cd / && run-parts --report /etc/cron.hourly\n');
  return { root, etc, spool, dest };
}

function run(tree: Tree): { status: number | null; out: string } {
  const result = spawnSync('bash', [], {
    input: [
      'set -euo pipefail',
      'log() { printf "log: %s\\n" "$*"; }',
      'skip() { printf "skip: %s\\n" "$*"; }',
      'die() { printf "die: %s\\n" "$*" >&2; exit 1; }',
      fn(script, 'disable_cache_churn_jobs'),
      `disable_cache_churn_jobs '${tree.etc}' '${tree.spool}' '${tree.dest}' 20261015`,
    ].join('\n'),
    encoding: 'utf8',
    cwd: repo,
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

const list = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).toSorted() : []);

describe('01-harden-vps.sh 4c: no cache-dropping or trimming cron job (TASK-108z)', () => {
  it.skipIf(!hasBash)('moves the jobs on the first run and does nothing on the second', () => {
    const tree = fixture();

    const first = run(tree);
    expect(first.status, first.out).toBe(0);
    expect(list(join(tree.dest, 'cron-hourly-disabled-20261015'))).toEqual(['free', 'fstrim']);
    expect(list(join(tree.dest, 'cron-daily-disabled-20261015'))).toEqual(['trim']);
    // Moved, not deleted: the content is what it was.
    expect(
      readFileSync(join(tree.dest, 'cron-hourly-disabled-20261015', 'free'), 'utf8'),
    ).toContain('drop_caches');
    // Everything else stays where it was, the weekly trim included.
    expect(list(join(tree.etc, 'cron.hourly'))).toEqual(['.placeholder', 'status']);
    expect(list(join(tree.etc, 'cron.daily'))).toEqual(['logrotate']);
    expect(list(join(tree.etc, 'cron.weekly'))).toEqual(['fstrim']);

    const second = run(tree);
    expect(second.status, second.out).toBe(0);
    expect(second.out).toContain('skip: no cron job drops the page cache or trims the disk');
    expect(second.out).not.toContain('moved');
    expect(list(join(tree.dest, 'cron-hourly-disabled-20261015'))).toEqual(['free', 'fstrim']);
    expect(list(join(tree.etc, 'cron.hourly'))).toEqual(['.placeholder', 'status']);
  });

  it.skipIf(!hasBash)('keeps both copies when the provider puts a moved job back', () => {
    const tree = fixture();
    expect(run(tree).status).toBe(0);
    writeFileSync(
      join(tree.etc, 'cron.hourly', 'free'),
      '#!/bin/sh\nsync; echo 3 > /proc/sys/vm/drop_caches\n',
    );

    const again = run(tree);
    expect(again.status, again.out).toBe(0);
    const moved = list(join(tree.dest, 'cron-hourly-disabled-20261015'));
    expect(moved).toHaveLength(3);
    expect(moved.filter((name) => name.startsWith('free'))).toHaveLength(2);
    expect(list(join(tree.etc, 'cron.hourly'))).toEqual(['.placeholder', 'status']);
  });

  for (const [path, body] of [
    ['cron.d/cache', '*/5 * * * * root echo 1 > /proc/sys/vm/drop_caches\n'],
    ['crontab', '17 * * * * root fstrim /\n'],
  ] as const) {
    it.skipIf(!hasBash)(
      `stops, moving nothing, on a job in ${path} whose schedule it cannot judge`,
      () => {
        const tree = fixture();
        writeFileSync(join(tree.etc, path), body);

        const result = run(tree);
        expect(result.status).toBe(1);
        expect(result.out).toContain(path);
        expect(result.out).toContain('Nothing was moved.');
        expect(list(tree.dest)).toEqual([]);
        expect(list(join(tree.etc, 'cron.hourly'))).toContain('free');
      },
    );
  }

  it.skipIf(!hasBash)('stops on a user crontab that trims', () => {
    const tree = fixture();
    writeFileSync(join(tree.spool, 'brick'), '0 * * * * /sbin/fstrim -a\n');
    const result = run(tree);
    expect(result.status).toBe(1);
    expect(list(tree.dest)).toEqual([]);
  });

  it('runs inside harden_host, against the real paths, and leaves fstrim.timer alone', () => {
    const harden = fn(script, 'harden_host');
    expect(harden).toContain(
      'disable_cache_churn_jobs /etc /var/spool/cron/crontabs /root "$(date -u +%Y%m%d)"',
    );
    // The weekly systemd timer is the trim the disks should get: nothing in the
    // script stops, disables or masks it.
    expect(script).not.toMatch(/systemctl\s+(stop|disable|mask)[^\n]*fstrim/u);
  });
});

/** Every `ufw` call configure_ufw makes (on stderr: the script sends ufw stdout to /dev/null), one line each, with SSH_FROM_ANYWHERE set as given. */
function ufwCalls(anywhere: '0' | '1'): string[] {
  const result = spawnSync('bash', [], {
    input: [
      'set -euo pipefail',
      'ufw() { printf "ufw %s\n" "$*" >&2; }',
      'log() { :; }',
      `SSH_FROM_ANYWHERE=${anywhere} SSH_PORT=22 ADMIN_SSH_CIDR=203.0.113.4/32`,
      'PRIVATE_CIDR=10.0.0.0/22 POD_CIDR=10.42.0.0/16 SERVICE_CIDR=10.43.0.0/16',
      fn(script, 'configure_ufw'),
      'configure_ufw',
    ].join('\n'),
    encoding: 'utf8',
    cwd: repo,
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stderr.split('\n').filter((line) => line.startsWith('ufw allow'));
}

describe('01-harden-vps.sh 5: SSH from anywhere only on request (owner, 2026-10-16)', () => {
  const anywhere = 'ufw allow 22/tcp comment ssh (anywhere, keys only)';
  const admin =
    'ufw allow from 203.0.113.4/32 to any port 22 proto tcp comment ssh (admin cidr only)';

  it.skipIf(!hasBash)('SSH_FROM_ANYWHERE=0 opens 22 to the admin CIDR alone', () => {
    const calls = ufwCalls('0');
    expect(calls).toContain(admin);
    // Port 22 only: `/22` in the private CIDR is not SSH.
    expect(calls.filter((c) => / port 22 |^ufw allow 22\//.test(c))).toEqual([admin]);
  });

  it.skipIf(!hasBash)('SSH_FROM_ANYWHERE=1 keeps the admin rule and adds the fleet rule', () => {
    const calls = ufwCalls('1');
    expect(calls).toContain(admin);
    expect(calls).toContain(anywhere);
    // Nothing else opens to anywhere but 80, 443 and 22.
    expect(calls.filter((c) => !c.includes(' from ')).map((c) => c.split(' ')[2])).toEqual([
      '80/tcp',
      '443/tcp',
      '22/tcp',
    ]);
  });

  it('asks before it opens SSH to the world', () => {
    expect(script).toMatch(/if \[\[ \$SSH_FROM_ANYWHERE == 1 \]\]; then\n  confirm_destructive/);
  });
});
