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
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
    const lookups = [...maintenance.matchAll(/kubectl get pods -l (\S+)/gu)].map((m) => m[1]);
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
});
