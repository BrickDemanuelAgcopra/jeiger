/**
 * TASK-108r · the Redis Sentinel container's CPU limit.
 * TASK-108w · the HAProxy config render-haproxy.sh writes.
 * TASK-119 · start-redis.sh, run against a real Sentinel in the pinned image.
 * TASK-119 · render-haproxy.sh, run twice in one pod's emptyDir as uid 99.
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

describe('Redis Sentinel container (TASK-108r, TASK-232)', () => {
  it('has room to run: a 500m limit (TASK-108r) over a 100m request (TASK-232)', () => {
    // At 20m the Sentinel on a loaded node was starved into TILT and restarted
    // 423 times (2026-11-09); the limit alone does not help under contention.
    expect(sentinel?.resources?.limits?.['cpu']).toBe('500m');
    expect(sentinel?.resources?.requests?.['cpu']).toBe('100m');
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

/** The pinned image, as the StatefulSet's `redis` container names it. */
const redisImage = (() => {
  const containers = (
    set as { spec?: { template?: { spec?: { containers?: { name: string; image?: string }[] } } } }
  )?.spec?.template?.spec?.containers;
  return containers?.find((container) => container.name === 'redis')?.image ?? '';
})();
const docker = (args: string[], input?: string) =>
  spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120_000 });
const hasDocker = docker(['version', '--format', '{{.Server.Version}}']).status === 0;

/** A pod's name under the test's namespace, as `fqdn` in start-redis.sh writes it. */
const fqdn = (pod: string) => `${pod}.redis-headless.test.svc.cluster.local`;

/**
 * Runs the real start-redis.sh as `redis-1` in one container of the pinned
 * image. `redis-2` is the master (its own loopback address) and a Sentinel
 * answers at `redis-0`'s, so the script takes the "a Sentinel has an opinion"
 * branch, which is the one every replica restart takes. Two edits only, both
 * checked: the template and password paths are the pod's own, and the closing
 * `exec redis-server` binds `redis-1`'s address and daemonizes, so the test can
 * ask the replica what it became. Redis refuses a bad config before it forks,
 * so a broken `replicaof` line fails the start itself.
 */
function startReplica(): { status: number | null; stdout: string; stderr: string } {
  const script = readFileSync(join(redisDir, 'start-redis.sh'), 'utf8');
  const template = readFileSync(join(redisDir, 'redis.conf'), 'utf8');
  const run = [
    'set -eu',
    'mkdir -p /config-template /secrets /data /scripts',
    "cat > /config-template/redis.conf <<'JEIGER_TEMPLATE_EOF'",
    template.replace(/\n$/u, ''),
    'JEIGER_TEMPLATE_EOF',
    "cat > /scripts/start-redis.sh <<'JEIGER_SCRIPT_EOF'",
    script.replace(/\n$/u, ''),
    'JEIGER_SCRIPT_EOF',
    "printf 'not-a-real-password' > /secrets/REDIS_PASSWORD",
    `printf '127.0.0.1 ${fqdn('redis-0')}\n127.0.0.2 ${fqdn('redis-1')}\n127.0.0.3 ${fqdn('redis-2')}\n' >> /etc/hosts`,
    // The master, redis-2.
    'redis-server --bind 127.0.0.3 --port 6379 --requirepass not-a-real-password --dir /tmp --daemonize yes >/dev/null',
    // A Sentinel at redis-0's address that knows redis-2 is the master.
    "cat > /tmp/sentinel.conf <<'JEIGER_SENTINEL_EOF'",
    'bind 127.0.0.1',
    'port 26379',
    'sentinel resolve-hostnames yes',
    'sentinel announce-hostnames yes',
    `sentinel monitor jeiger ${fqdn('redis-2')} 6379 2`,
    'sentinel auth-pass jeiger not-a-real-password',
    'JEIGER_SENTINEL_EOF',
    'redis-sentinel /tmp/sentinel.conf --daemonize yes >/dev/null',
    'i=0; until [ -n "$(redis-cli -h 127.0.0.1 -p 26379 --raw sentinel get-master-addr-by-name jeiger 2>/dev/null)" ]; do i=$((i+1)); [ $i -lt 50 ] || { echo "sentinel never answered" >&2; exit 3; }; sleep 0.2; done',
    // Only the final exec changes; refuse to run if it no longer matches.
    `grep -qx 'exec redis-server "$CONFIG"' /scripts/start-redis.sh || { echo 'start-redis.sh no longer ends in exec redis-server "$CONFIG"' >&2; exit 4; }`,
    `sed -i 's|^exec redis-server "$CONFIG"$|redis-server "$CONFIG" --bind 127.0.0.2 --daemonize yes|' /scripts/start-redis.sh`,
    'POD_NAME=redis-1 POD_NAMESPACE=test sh /scripts/start-redis.sh',
    'echo "--- replicaof in the written config:"',
    'grep "^replicaof" /data/redis.conf',
    'i=0; until REDISCLI_AUTH=not-a-real-password redis-cli -h 127.0.0.2 -p 6379 info replication 2>/dev/null | tr -d "\r" | grep -qx "master_link_status:up"; do i=$((i+1)); [ $i -lt 100 ] || { echo "replica never linked" >&2; exit 5; }; sleep 0.2; done',
    'echo "--- replica:"',
    'REDISCLI_AUTH=not-a-real-password redis-cli -h 127.0.0.2 -p 6379 info replication | tr -d "\r" | grep -E "^(role|master_host|master_link_status):"',
  ].join('\n');
  return docker(['run', '--rm', '-i', '--entrypoint', 'sh', redisImage], run);
}

describe('start-redis.sh against a real Sentinel (TASK-119)', () => {
  it.skipIf(!hasDocker)(
    'starts a replica of the master the Sentinel names, from a config Redis accepts',
    () => {
      expect(redisImage).toMatch(/^redis:[\d.]+@sha256:[\da-f]{64}$/u);
      const result = startReplica();
      expect(result.stderr).not.toContain('FATAL CONFIG FILE ERROR');
      expect(result.status, result.stderr).toBe(0);
      const master = 'redis-2.redis-headless.test.svc.cluster.local';
      expect(result.stdout).toContain(
        `start-redis: sentinel at redis-0.redis-headless.test.svc.cluster.local reports master ${master}\n`,
      );
      expect(result.stdout).toContain(`\nreplicaof ${master} 6379\n`);
      expect(result.stdout).toContain('role:slave\n');
      expect(result.stdout).toContain(`master_host:${master}\n`);
      expect(result.stdout).toContain('master_link_status:up');
    },
    180_000,
  );
});

/** The pinned HAProxy image, as the proxy Deployment's `render-config` initContainer names it. */
const haproxyImage = (() => {
  const doc = parseAllDocuments(readFileSync(join(redisDir, 'haproxy.yaml'), 'utf8'))
    .map(
      (d) =>
        d.toJS() as {
          kind?: string;
          spec?: { template?: { spec?: { initContainers?: { name: string; image?: string }[] } } };
        } | null,
    )
    .find((d) => d?.kind === 'Deployment');
  return (
    doc?.spec?.template?.spec?.initContainers?.find((c) => c.name === 'render-config')?.image ?? ''
  );
})();

/**
 * Runs the real render-haproxy.sh, with its real `haproxy -c`, twice in one
 * directory as uid 99 (the pod's user). The second run is the initContainer
 * running again in the same pod after a node reboot, when the emptyDir still
 * holds the first render at mode 0400. Only the three mount paths move.
 */
function renderTwice(): { status: number | null; stdout: string; stderr: string } {
  const run = [
    'set -eu',
    'W=/tmp/w',
    'mkdir -p "$W/config-template" "$W/config" "$W/secrets"',
    'cat > "$W/config-template/haproxy.cfg.template" <<\'JEIGER_TEMPLATE_EOF\'',
    readFileSync(join(redisDir, 'haproxy.cfg.template'), 'utf8').replace(/\n$/u, ''),
    'JEIGER_TEMPLATE_EOF',
    'cat > "$W/render.sh" <<\'JEIGER_SCRIPT_EOF\'',
    readFileSync(join(redisDir, 'render-haproxy.sh'), 'utf8').replace(/\n$/u, ''),
    'JEIGER_SCRIPT_EOF',
    'printf \'not-a-real-password\' > "$W/secrets/REDIS_PASSWORD"',
    'sed -i "s|/config-template/|$W/config-template/|; s|/config/haproxy.cfg|$W/config/haproxy.cfg|; s|/secrets/REDIS_PASSWORD|$W/secrets/REDIS_PASSWORD|" "$W/render.sh"',
    'POD_NAMESPACE=staging-data sh "$W/render.sh" >/dev/null 2>&1',
    'echo "first: $(stat -c %a "$W/config/haproxy.cfg")"',
    'POD_NAMESPACE=staging-data sh "$W/render.sh" 2>&1 | grep -E "^render-haproxy|Permission denied|ALERT"',
    'echo "second: $(stat -c %a "$W/config/haproxy.cfg")"',
    'echo "servers: $(grep -c "^    server redis-" "$W/config/haproxy.cfg")"',
    'echo "leftover: $(ls "$W/config" | tr "\n" " ")"',
  ].join('\n');
  return docker(['run', '--rm', '-i', '--user', '99', '--entrypoint', 'sh', haproxyImage], run);
}

describe('render-haproxy.sh when the initContainer runs again (TASK-119)', () => {
  it.skipIf(!hasDocker)(
    'replaces its own read-only render instead of failing on it',
    () => {
      expect(haproxyImage).toMatch(/^haproxy:[\w.-]+@sha256:[\da-f]{64}$/u);
      const result = renderTwice();
      expect(result.stdout).not.toContain('Permission denied');
      expect(result.status, result.stderr + result.stdout).toBe(0);
      expect(result.stdout).toContain('first: 400\n');
      expect(result.stdout).toContain('render-haproxy: configuration written and validated\n');
      expect(result.stdout).toContain('second: 400\n');
      expect(result.stdout).toContain('servers: 3\n');
      expect(result.stdout).toContain('leftover: haproxy.cfg \n');
    },
    180_000,
  );
});
