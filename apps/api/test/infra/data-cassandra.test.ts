/**
 * The Cassandra data-plane manifests: what selects the nodes, and what the
 * liveness probe costs.
 *
 * `app.kubernetes.io/name: cassandra` is on the nodes AND on every init, repair
 * and snapshot Job pod, so a selector that stops there selects Jobs. It bit
 * three times: the prod anti-affinity kept `cassandra-init` from scheduling
 * (2026-10-12), the PodDisruptionBudget could not be computed at all
 * ("jobs.batch does not implement the scale subresource", 2026-10-14), and the
 * maintenance scripts `kubectl exec`'d into their own pods. Every selector
 * meant for the nodes therefore also names `component: database`.
 *
 * Liveness is a TCP check, not `nodetool`: a JVM per probe against a 1-CPU
 * limit timed out under load and restarted healthy nodes (staging-data,
 * 2026-10-14).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';

const base = resolve(import.meta.dirname, '../../../../infra/k8s/data/base/cassandra');
const NODES = {
  'app.kubernetes.io/name': 'cassandra',
  'app.kubernetes.io/component': 'database',
};

interface Doc {
  kind?: string;
  metadata?: { name?: string };
  spec?: Record<string, unknown>;
}

const docs = (file: string): Doc[] =>
  parseAllDocuments(readFileSync(resolve(base, file), 'utf8'))
    .map((doc) => doc.toJS() as Doc | null)
    .filter((doc): doc is Doc => doc !== null);

const statefulset = docs('statefulset.yaml');
const maintenance = readFileSync(resolve(base, 'maintenance.yaml'), 'utf8');

function exporterProbe(): { command: string[]; timeoutSeconds: number } {
  const set = statefulset.find((doc) => doc.kind === 'StatefulSet');
  const template = set?.spec?.['template'] as
    { spec: { containers: Record<string, unknown>[] } } | undefined;
  const exporter = template?.spec.containers.find((c) => c['name'] === 'jmx-exporter') ?? {};
  const probe = exporter['readinessProbe'] as
    { exec: { command: string[] }; timeoutSeconds: number } | undefined;
  return { command: probe?.exec.command ?? [], timeoutSeconds: probe?.timeoutSeconds ?? 0 };
}

describe('Cassandra manifests', () => {
  it('selects the nodes, never a Job, in both Services and the PodDisruptionBudget', () => {
    const services = statefulset.filter((doc) => doc.kind === 'Service');
    expect(services.map((doc) => doc.metadata?.name).toSorted()).toEqual([
      'cassandra',
      'cassandra-headless',
    ]);
    for (const service of services) {
      expect(service.spec?.['selector'], service.metadata?.name).toEqual(NODES);
    }
    const budget = statefulset.find((doc) => doc.kind === 'PodDisruptionBudget');
    const selector = budget?.spec?.['selector'] as { matchLabels?: unknown } | undefined;
    expect(selector?.matchLabels).toEqual(NODES);
  });

  it('runs maintenance against the nodes only', () => {
    const lookups = [...maintenance.matchAll(/kubectl get pods\s+(?:\\\s+)?-l (\S+)/gu)].map(
      (m) => m[1],
    );
    expect(lookups).toHaveLength(2);
    for (const selector of lookups) {
      expect(selector).toBe(
        'app.kubernetes.io/name=cassandra,app.kubernetes.io/component=database',
      );
    }
  });

  it('checks liveness with a TCP connect to the intra-node port, and keeps statusbinary for readiness', () => {
    const set = statefulset.find((doc) => doc.kind === 'StatefulSet');
    const template = set?.spec?.['template'] as
      { spec: { containers: Record<string, unknown>[] } } | undefined;
    const containers = template?.spec.containers ?? [];
    const cassandra = containers.find((container) => container['name'] === 'cassandra') ?? {};
    expect(cassandra['livenessProbe']).toMatchObject({ tcpSocket: { port: 'intra-node' } });
    expect(cassandra['livenessProbe']).not.toHaveProperty('exec');
    for (const probe of ['startupProbe', 'readinessProbe']) {
      expect(JSON.stringify(cassandra[probe]), probe).toContain('nodetool statusbinary');
    }
    const ports = cassandra['ports'] as { name: string; containerPort: number }[];
    expect(ports.find((port) => port.name === 'intra-node')?.containerPort).toBe(7000);
  });

  it('bounds the exporter probe under the kubelet timeout, and lets pause reap the rest (TASK-108z)', () => {
    const set = statefulset.find((doc) => doc.kind === 'StatefulSet');
    const template = set?.spec?.['template'] as
      | { spec: { shareProcessNamespace?: boolean; containers: Record<string, unknown>[] } }
      | undefined;
    // The probe is a pipeline under `sh -c`: a kubelet timeout kills sh alone,
    // and its children land on the container's PID 1 (java), which never
    // reaps them. wget's own -T makes sh finish, and reap, first; -T bounds
    // each wait, not the total, so the shared PID namespace (pause as PID 1)
    // still reaps whatever a longer scrape orphans.
    const { command, timeoutSeconds } = exporterProbe();
    const seconds = Number(/wget -T (\d+) /u.exec(command[2] ?? '')?.[1]);
    expect(seconds).toBeLessThan(timeoutSeconds);
    expect(command[2]).toContain('grep -q "^cassandra_"');
    expect(command[2]).not.toMatch(/\btimeout\b/u);
    expect(template?.spec.shareProcessNamespace).toBe(true);
  });

  it('gives the jmx-exporter a CPU a JMX walk can finish in, and probes it half as often (TASK-108z)', () => {
    const set = statefulset.find((doc) => doc.kind === 'StatefulSet');
    const template = set?.spec?.['template'] as
      { spec: { containers: Record<string, unknown>[] } } | undefined;
    // At 200m it was throttled in 60 % of periods and a scrape did not answer
    // in 40 s, so the 15 s probe timed out ~1,400 times in two days.
    const exporter = template?.spec.containers.find((c) => c['name'] === 'jmx-exporter') ?? {};
    expect(exporter['resources']).toEqual({
      requests: { cpu: '100m', memory: '192Mi' },
      limits: { cpu: '1', memory: '256Mi' },
    });
    // Every probe is a full walk: every 60 s, and still five minutes of
    // failures (5 x 60 s, was 10 x 30 s) before the sidecar is unready.
    expect(exporter['readinessProbe']).toMatchObject({
      periodSeconds: 60,
      timeoutSeconds: 15,
      failureThreshold: 5,
    });
  });
});

describe('maintenance CronJobs keep going past a node they cannot reach', () => {
  const hasSh = spawnSync('sh', ['-c', 'exit 0']).status === 0;
  const scriptOf = (name: string): string | undefined =>
    (
      parseAllDocuments(maintenance)
        .map((doc) => doc.toJS() as Doc | null)
        .find((doc) => doc?.kind === 'CronJob' && doc.metadata?.name === name)?.spec as
        | { jobTemplate: { spec: { template: { spec: { containers: { args: string[] }[] } } } } }
        | undefined
    )?.jobTemplate.spec.template.spec.containers[0]?.args[0];

  // A stand-in for kubectl: three nodes. $FAIL_NODE is unreachable the way a
  // restarting node is ("Failed to connect to '127.0.0.1:7199'"), and
  // `listsnapshots` lists today's tag for each keyspace in $LISTED, in the
  // format cassandra 5.0.9 prints (measured).
  const kubectl = [
    'kubectl() {',
    '  if [ "$1" = get ]; then printf "cassandra-0\\ncassandra-1\\ncassandra-2\\n"; return 0; fi',
    '  echo "kubectl $*" >> "$CALLS"',
    '  if [ "$2" = "$FAIL_NODE" ]; then echo "nodetool: Failed to connect" >&2; return 1; fi',
    '  case "$*" in *listsnapshots*)',
    '    printf "Snapshot Details: \\nSnapshot name   Keyspace name Column family name True size\\n"',
    '    for k in $LISTED; do printf "jeiger-%s %s t 1.05 KiB\\n" "$(date -u +%Y%m%d)" "$k"; done ;;',
    '  esac',
    '  return 0',
    '}',
  ].join('\n');

  /** Runs the CronJob's script under sh; returns its nodetool calls, and the result. */
  // The tag is the script's `date -u`, so it is read from the same clock: a
  // `new Date()` here is a second clock, which disagrees across UTC midnight and
  // under TASK-165's shifted `Date`.
  function shellToday(): string {
    return spawnSync('sh', ['-c', 'date -u +%Y%m%d'], { encoding: 'utf8' }).stdout.trim();
  }

  function run(name: string, env: { FAIL_NODE?: string; LISTED?: string } = {}) {
    const script = scriptOf(name);
    expect(script, name).toBeDefined();
    const calls = resolve(mkdtempSync(join(tmpdir(), `${name}-`)), 'calls');
    writeFileSync(calls, '');
    // On stdin, not `-c`: see helm-chart.test.ts — a Windows command line loses
    // backslashes on its way into MSYS's sh.
    const result = spawnSync('sh', [], {
      input: `${kubectl}\n${script ?? ''}`,
      encoding: 'utf8',
      env: {
        ...process.env,
        CALLS: calls,
        SNAPSHOT_KEEP_DAYS: '7',
        FAIL_NODE: env.FAIL_NODE ?? 'cassandra-0',
        LISTED: env.LISTED ?? '',
      },
    });
    const lines = readFileSync(calls, 'utf8').split('\n').filter(Boolean);
    /** The nodes `nodetool <verb>` ran on, and with what arguments after the verb. */
    const ran = (verb: string): string[] =>
      lines
        .filter((line) => line.includes(` nodetool ${verb}`))
        .map((line) => `${line.split(' ')[2]}:${line.split(` nodetool ${verb}`)[1]?.trim() ?? ''}`);
    return { ran, result };
  }

  const ALL = 'jeiger_core jeiger_social jeiger_game jeiger_analytics';

  it.skipIf(!hasSh)('cassandra-snapshot snapshots every reachable node, then fails', () => {
    const { ran, result } = run('cassandra-snapshot');
    const tag = `jeiger-${shellToday()}`;
    expect(ran('snapshot')).toEqual([
      `cassandra-1:-t ${tag} ${ALL}`,
      `cassandra-2:-t ${tag} ${ALL}`,
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no snapshot on: cassandra-0');
    expect(result.stdout).not.toContain('cassandra-snapshot: done');
  });

  it.skipIf(!hasSh)('a same-day re-run counts what the nightly run took as done', () => {
    // staging-data, 2026-10-15: the nightly run had taken jeiger-20261015, and a
    // manual run then failed on all three nodes ("already exists", exit 2).
    const { ran, result } = run('cassandra-snapshot', { FAIL_NODE: '', LISTED: ALL });
    expect(ran('snapshot')).toEqual([]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('already on cassandra-0; counting it as done');
    expect(result.stdout).toContain('cassandra-snapshot: done');
  });

  it.skipIf(!hasSh)('a same-day re-run snapshots only the keyspaces still missing', () => {
    const { ran, result } = run('cassandra-snapshot', {
      FAIL_NODE: '',
      LISTED: 'jeiger_core jeiger_social',
    });
    const tag = `jeiger-${shellToday()}`;
    expect(ran('snapshot')).toEqual(
      ['cassandra-0', 'cassandra-1', 'cassandra-2'].map(
        (node) => `${node}:-t ${tag} jeiger_game jeiger_analytics`,
      ),
    );
    expect(result.status).toBe(0);
  });

  it.skipIf(!hasSh)('cassandra-repair repairs every reachable node, then fails', () => {
    const { ran, result } = run('cassandra-repair');
    expect(ran('repair')).toEqual([
      'cassandra-0:-pr -full',
      'cassandra-1:-pr -full',
      'cassandra-2:-pr -full',
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('not repaired: cassandra-0');
    expect(result.stdout).toContain('cassandra-repair: cassandra-2 done');
    expect(result.stdout).not.toContain('ring repaired');
  });
});

const docker = (...args: string[]) =>
  spawnSync('docker', args, { encoding: 'utf8', timeout: 120_000 });

/**
 * TASK-108z: the exporter's readiness probe, run as the kubelet runs it, in the
 * busybox the exporter image is built on, against an endpoint that accepts and
 * never answers (a JMX walk that does not finish). PID 1 is `sleep`, which
 * reaps nothing, as the exporter's `java` reaps nothing. The probe must fail on
 * its own inside `timeoutSeconds` and leave no zombie; the old probe ran until
 * the kubelet killed `sh` and orphaned `wget` and `grep`. Skipped where Docker
 * is not running; CI's runners have it.
 */
describe('the jmx-exporter readiness probe orphans nothing (TASK-108z)', () => {
  const hasDocker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
  const dockerfile = readFileSync(resolve(base, '../../images/jmx-exporter.Dockerfile'), 'utf8');
  const image = /^ARG JMX_EXPORTER_BASE_IMAGE=(\S+)$/mu.exec(dockerfile)?.[1] ?? '';
  const name = `jeiger-probe-${process.pid}-${Date.now()}`;
  const listen = (script: string): void => {
    expect(docker('exec', '-d', name, 'sh', '-c', `${script} | nc -l -p 9404`).status).toBe(0);
    const up = docker(
      'exec',
      name,
      'sh',
      '-c',
      'for i in $(seq 50); do netstat -ltn | grep -q ":9404 " && exit 0; sleep 0.1; done; exit 1',
    );
    expect(up.status, 'listener on :9404').toBe(0);
  };
  const zombies = (): string[] =>
    docker('exec', name, 'ps', '-o', 'stat,args')
      .stdout.split('\n')
      .filter((l) => l.startsWith('Z'));

  it.skipIf(!hasDocker)(
    'passes a healthy scrape, fails a hung one in time, and leaves no zombie',
    () => {
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/u);
      const { command, timeoutSeconds } = exporterProbe();
      try {
        const started = docker(
          'run',
          '-d',
          '--name',
          name,
          '--entrypoint',
          '/bin/sleep',
          image,
          '600',
        );
        expect(started.status, started.stderr).toBe(0);

        listen(String.raw`printf 'HTTP/1.0 200 OK\r\n\r\njmx_scrape_error 0\ncassandra_up 1\n'`);
        expect(docker('exec', name, ...command).status, 'healthy').toBe(0);

        listen('sleep 600');
        const before = Date.now();
        const hung = docker('exec', name, ...command);
        expect(hung.status, 'hung').not.toBe(0);
        expect(Date.now() - before).toBeLessThan(timeoutSeconds * 1000);
        expect(zombies()).toEqual([]);
      } finally {
        docker('rm', '-f', name);
      }
    },
    180_000,
  );
});
