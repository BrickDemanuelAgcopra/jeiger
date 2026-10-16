/**
 * TASK-108z · PDD §17 · the first prod install of the observability stack.
 *
 * `02-verify.sh prod` reported "47 target(s) up and 5 DOWN" and named none of
 * them. Two defects, both pinned here:
 *
 * 1. The detail grep expected `"health":"down"` before `"lastError"`, but
 *    Prometheus writes `lastError` first, so it printed nothing on every run.
 *    `down_targets` (infra/observability/lib.sh) replaces it, and runs here
 *    against a real `/api/v1/targets` body captured from that install.
 * 2. The five were node-exporter (:9100) and etcd metrics (:2381) on every node
 *    except Prometheus's own: flannel masquerades a pod's packet to another
 *    node's IP, so the scrape arrives from the node's private address, which
 *    UFW admitted only for k3s's own ports. `01-harden-vps.sh` (c2) admits both
 *    from the private network, and `08-etcd-metrics.sh` refuses to restart k3s
 *    without the 2381 rule.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const repo = resolve(import.meta.dirname, '../../../..');
const read = (path: string): string =>
  readFileSync(resolve(repo, path), 'utf8').replaceAll('\r\n', '\n');
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;

/** The text of one shell function, as the file defines it. */
function fn(source: string, name: string): string {
  const start = source.indexOf(`${name}() {`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('\n}\n', start) + 3);
}

/**
 * Run `script` with `$DATA` set. The script goes in on stdin, never as a `-c`
 * argument: on Windows the argv round trip strips backslashes, which silently
 * rewrote down_targets' sed (`[^"\\]`) into one that matched nothing.
 */
function bash(script: string, data: string): { status: number | null; out: string } {
  const result = spawnSync('bash', [], {
    input: script,
    env: { ...process.env, DATA: data },
    encoding: 'utf8',
    cwd: repo,
  });
  return { status: result.status, out: result.stdout };
}

/** What Prometheus serves: the capture, minified the way Go's encoder writes it. */
const capture = JSON.stringify(
  JSON.parse(read('apps/api/test/infra/prometheus-targets.capture.json')) as unknown,
);

describe('down_targets names every DOWN target with its error (02-verify.sh §3)', () => {
  const downTargets = fn(read('infra/observability/lib.sh'), 'down_targets');
  const run = 'down_targets <<<"$DATA"\n';

  it.skipIf(!hasBash)('prints the five the first prod install had, url and error', () => {
    const { status, out } = bash(`set -euo pipefail\n${downTargets}${run}`, capture);
    expect(status).toBe(0);
    expect(out.trimEnd().split('\n')).toEqual([
      'http://10.0.0.1:9100/metrics  Get "http://10.0.0.1:9100/metrics": context deadline exceeded',
      'http://10.0.0.3:9100/metrics  Get "http://10.0.0.3:9100/metrics": context deadline exceeded',
      'http://10.0.0.2:2381/metrics  Get "http://10.0.0.2:2381/metrics": dial tcp 10.0.0.2:2381: connect: connection refused',
      'http://10.0.0.3:2381/metrics  Get "http://10.0.0.3:2381/metrics": context deadline exceeded',
      'http://10.0.0.1:2381/metrics  Get "http://10.0.0.1:2381/metrics": context deadline exceeded',
    ]);
  });

  it.skipIf(!hasBash)('names exactly as many as the DOWN count beside it', () => {
    const down = capture.split('"health":"down"').length - 1;
    expect(down).toBe(5);
    expect(bash(`${downTargets}${run}`, capture).out.trimEnd().split('\n')).toHaveLength(down);
  });

  it.skipIf(!hasBash)('prints nothing, and succeeds, when every target is up', () => {
    const allUp = capture.replaceAll('"health":"down"', '"health":"up"');
    const { status, out } = bash(`set -euo pipefail\n${downTargets}${run}`, allUp);
    expect(status).toBe(0);
    expect(out).toBe('');
  });

  it('is what 02-verify.sh prints under the DOWN failure', () => {
    expect(read('infra/observability/02-verify.sh')).toMatch(/down_targets <<<"\$targets"/);
  });
});

describe('UFW admits the scrapes Prometheus makes from another node (TASK-108z)', () => {
  const harden = read('infra/k8s/bootstrap/01-harden-vps.sh');
  const ufw = fn(harden, 'configure_ufw');
  const etcd = read('infra/k8s/bootstrap/08-etcd-metrics.sh');

  it.each([
    ['9100', 'node-exporter (prometheus, masqueraded)'],
    ['2381', 'etcd metrics (prometheus, masqueraded)'],
  ])('01-harden-vps.sh allows %s/tcp from the private network only', (port, comment) => {
    expect(ufw).toContain(
      `ufw allow from "$PRIVATE_CIDR" to any port ${port} proto tcp \\\n    comment '${comment}'`,
    );
    // Never from anywhere: the public interface stays denied.
    expect(ufw).not.toMatch(new RegExp(`ufw allow ${port}\\b`));
  });

  it('08-etcd-metrics.sh suggests the same rule 01-harden-vps.sh writes', () => {
    expect(etcd).toContain(
      `ufw allow from <PRIVATE_CIDR> to any port 2381 proto tcp comment 'etcd metrics (prometheus, masqueraded)'`,
    );
  });

  it('08-etcd-metrics.sh checks the rule before it restarts k3s, and in --verify', () => {
    const guard = etcd.indexOf('ufw_admits_metrics ||');
    expect(guard).toBeGreaterThan(0);
    // The restart itself, not the header's "To undo: … `systemctl restart k3s`".
    const restart = etcd.search(/^systemctl restart k3s$/m);
    expect(restart).toBeGreaterThan(0);
    expect(guard).toBeLessThan(restart);
    expect(fn(etcd, 'verify')).toContain('if ufw_admits_metrics; then');
  });

  it.skipIf(!hasBash)('ufw_admits_metrics reads the real `ufw status` formats', () => {
    const check = fn(etcd, 'ufw_admits_metrics');
    // A stub `ufw` that prints $STATUS, so the function's own grep is what is tested.
    const run = (status: string): number | null =>
      bash(
        `set -euo pipefail\nufw() { printf '%s\\n' "$DATA"; }\n${check}\nufw_admits_metrics\n`,
        status,
      ).status;
    const head =
      'Status: active\n\nTo                         Action      From\n--                         ------      ----\n';
    // `ufw status` (what the function runs) and `ufw status verbose`, as jeiger-2 prints them.
    expect(
      run(
        `${head}2381/tcp                   ALLOW       10.0.0.0/22                # etcd metrics`,
      ),
    ).toBe(0);
    expect(
      run(
        `${head}2381/tcp                   ALLOW IN    10.0.0.0/22                # etcd metrics`,
      ),
    ).toBe(0);
    // The fleet as it was on 2026-10-16: no 2381 rule.
    expect(
      run(
        `${head}2379:2380/tcp              ALLOW       10.0.0.0/22                # embedded etcd`,
      ),
    ).toBe(1);
    expect(run(`${head}12381/tcp                  ALLOW       10.0.0.0/22`)).toBe(1);
    expect(run(`${head}2381/tcp                   DENY        10.0.0.0/22`)).toBe(1);
    expect(run(`${head}2381/tcp (v6)              ALLOW       Anywhere (v6)`)).toBe(1);
    // Open to the internet is not the rule: --verify must not call that fixed.
    expect(run(`${head}2381/tcp                   ALLOW       Anywhere`)).toBe(1);
  });
});
