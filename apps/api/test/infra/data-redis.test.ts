/**
 * TASK-108r · the Redis Sentinel container's CPU limit.
 * TASK-108w · the HAProxy config render-haproxy.sh writes.
 *
 * At 100m the sentinel was throttled in 26–40% of all CFS periods, its event
 * loop stalled past the 2 s TILT threshold, and liveness restarted it (prod
 * redis-0 136, staging redis-2 130). The limit is 500m; the request is
 * unchanged, so nothing more is reserved. `data-plane-quota.test.ts` holds both
 * data namespaces to the extra +1.2 CPU of limits.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';

interface Container {
  name: string;
  resources?: { requests?: Record<string, string>; limits?: Record<string, string> };
}

const manifest = resolve(
  import.meta.dirname,
  '../../../../infra/k8s/data/base/redis/statefulset.yaml',
);
const set = parseAllDocuments(readFileSync(manifest, 'utf8'))
  .map(
    (doc) =>
      doc.toJS() as {
        kind?: string;
        spec?: { template?: { spec?: { containers?: Container[] } } };
      } | null,
  )
  .find((doc) => doc?.kind === 'StatefulSet');
const sentinel = set?.spec?.template?.spec?.containers?.find(
  (container) => container.name === 'sentinel',
);

describe('Redis Sentinel container (TASK-108r)', () => {
  it('has room to run: a 500m limit over an unchanged 20m request', () => {
    expect(sentinel?.resources?.limits?.['cpu']).toBe('500m');
    expect(sentinel?.resources?.requests?.['cpu']).toBe('20m');
  });
});

const redisDir = resolve(import.meta.dirname, '../../../../infra/k8s/data/base/redis');
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;

/**
 * Runs the real render-haproxy.sh with its three mount paths moved into a temp
 * directory and its closing `haproxy -c` turned into a no-op. The pinned
 * binary validates the file in the pod's initContainer; this checks what the
 * script writes.
 */
function renderHaproxy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'render-haproxy-'));
  // Forward slashes: the paths are spliced into a bash script.
  const work = dir.replaceAll('\\', '/');
  const repoRedis = redisDir.replaceAll('\\', '/');
  try {
    const script = [
      'set -eu',
      `W='${work}'`,
      'mkdir -p "$W/config-template" "$W/config" "$W/secrets"',
      `cp '${repoRedis}/haproxy.cfg.template' "$W/config-template/"`,
      'printf \'not-a-real-password\' > "$W/secrets/REDIS_PASSWORD"',
      `sed -e "s|/config-template/|$W/config-template/|; s|/config/haproxy.cfg|$W/config/haproxy.cfg|; s|/secrets/REDIS_PASSWORD|$W/secrets/REDIS_PASSWORD|; s|^haproxy -c -f|: haproxy -c -f|" '${repoRedis}/render-haproxy.sh' > "$W/render.sh"`,
      'POD_NAMESPACE=staging-data sh "$W/render.sh" >/dev/null',
      'cat "$W/config/haproxy.cfg"',
    ].join('\n');
    const run = spawnSync('bash', [], { input: script, encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`render-haproxy.sh failed: ${run.stderr}`);
    return run.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.runIf(hasBash)('redis-haproxy rendered config (TASK-108w)', () => {
  const rendered = hasBash ? renderHaproxy() : '';
  const servers = rendered.split('\n').filter((line) => /^\s+server /.test(line));

  it('renders one fully-qualified server line per replica', () => {
    expect(servers).toHaveLength(3);
    expect(servers[0]).toContain('redis-0.redis-headless.staging-data.svc.cluster.local:6379');
  });

  it('cuts every session to a node the moment it fails the role:master check', () => {
    // Without it, a Sentinel failover leaves the long-lived BullMQ and
    // XREADGROUP sockets on the demoted node, answering READONLY (rc.7).
    for (const line of servers) {
      expect(line).toContain('check inter 1s fall 2 rise 2 on-marked-down shutdown-sessions ');
    }
  });

  it('substitutes the password and leaves no placeholder', () => {
    expect(rendered).toContain('tcp-check send AUTH\\ not-a-real-password\\r\\n');
    expect(rendered).not.toContain('__REDIS_PASSWORD__');
  });
});
