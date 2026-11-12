/**
 * TASK-108q · the data planes fit their namespace quotas at their peak.
 *
 * `infra/k8s/bootstrap/manifests/10-quotas.yaml` sizes `staging-data` and
 * `prod-data` from a hand-written table. This recomputes it from what is
 * actually deployed — `kubectl kustomize` of each overlay, plus the OpenSearch
 * Helm values the overlay does not render — at the moment that needs the most:
 * every store and sidecar, every Job and CronJob pod at once, and one surge pod
 * per Deployment. A pod counts as `max(sum of its containers, its largest init
 * container)`, which is what a ResourceQuota charges, and a container that
 * names no value takes the namespace's LimitRange default, as admission would.
 *
 * Staging's Cassandra going from one CPU to two (TASK-108q) is the change this
 * was written for: 15.8 CPU of limits at steady state against a quota of 16
 * would have refused the first CronJob pod.
 *
 * `kubectl` is on every CI runner (ubuntu-24.04) and on the operators'
 * machines; without it this fails rather than skips, because a quota check
 * that silently does not run is how the table drifted in the first place.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';

const repo = resolve(import.meta.dirname, '../../../..');
const data = resolve(repo, 'infra/k8s/data');

type Quantity = 'requests.cpu' | 'requests.memory' | 'limits.cpu' | 'limits.memory';
type Totals = Record<Quantity | 'pods', number>;
type Resources = Partial<Record<'requests' | 'limits', Partial<Record<'cpu' | 'memory', string>>>>;
interface Container {
  name: string;
  resources?: Resources;
}
interface PodSpec {
  containers: Container[];
  initContainers?: Container[];
}
interface Doc {
  kind?: string;
  metadata?: { name?: string; namespace?: string };
  spec?: Record<string, unknown>;
}

const cores = (v: string): number => (v.endsWith('m') ? Number(v.slice(0, -1)) / 1000 : Number(v));
const mebibytes = (v: string): number => {
  const units: Record<string, number> = { Ki: 1 / 1024, Mi: 1, Gi: 1024 };
  const unit = v.slice(-2);
  if (!(unit in units)) throw new Error(`unexpected memory quantity ${v}`);
  return Number(v.slice(0, -2)) * (units[unit] ?? 0);
};
const amount = (key: Quantity, value: string): number =>
  key.endsWith('cpu') ? cores(value) : mebibytes(value);

const empty = (): Totals => ({
  'requests.cpu': 0,
  'requests.memory': 0,
  'limits.cpu': 0,
  'limits.memory': 0,
  pods: 0,
});
const QUANTITIES: Quantity[] = ['requests.cpu', 'requests.memory', 'limits.cpu', 'limits.memory'];

const docsOf = (text: string): Doc[] =>
  parseAllDocuments(text)
    .map((doc) => doc.toJS() as Doc | null)
    .filter((doc): doc is Doc => doc !== null);

const quotas = docsOf(
  readFileSync(resolve(repo, 'infra/k8s/bootstrap/manifests/10-quotas.yaml'), 'utf8'),
);

function limitRangeDefaults(namespace: string): Record<Quantity, string> {
  const range = quotas.find((d) => d.kind === 'LimitRange' && d.metadata?.namespace === namespace);
  const limits = range?.spec?.['limits'] as
    { default: Record<string, string>; defaultRequest: Record<string, string> }[] | undefined;
  const item = limits?.[0];
  if (!item) throw new Error(`no LimitRange for ${namespace}`);
  return {
    'requests.cpu': item.defaultRequest['cpu'] ?? '0',
    'requests.memory': item.defaultRequest['memory'] ?? '0',
    'limits.cpu': item.default['cpu'] ?? '0',
    'limits.memory': item.default['memory'] ?? '0',
  };
}

/** What one pod is charged: max(sum of containers, largest init container). */
function podCharge(pod: PodSpec, defaults: Record<Quantity, string>): Totals {
  const of = (container: Container, key: Quantity): number => {
    const [kind, resource] = key.split('.') as ['requests' | 'limits', 'cpu' | 'memory'];
    return amount(key, container.resources?.[kind]?.[resource] ?? defaults[key]);
  };
  const charge = empty();
  for (const key of QUANTITIES) {
    const sum = pod.containers.reduce((total, container) => total + of(container, key), 0);
    const init = Math.max(0, ...(pod.initContainers ?? []).map((container) => of(container, key)));
    charge[key] = Math.max(sum, init);
  }
  charge.pods = 1;
  return charge;
}

function add(into: Totals, charge: Totals, times: number): void {
  for (const key of [...QUANTITIES, 'pods'] as const) into[key] += charge[key] * times;
}

function peak(env: 'staging' | 'prod'): Totals {
  const render = spawnSync('kubectl', ['kustomize', resolve(data, `overlays/${env}/data`)], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (render.error !== undefined || render.status !== 0) {
    throw new Error(
      `kubectl kustomize failed for ${env} — this test needs kubectl on PATH: ` +
        `${render.error?.message ?? render.stderr}`,
    );
  }
  const docs = docsOf(render.stdout);
  const defaults = limitRangeDefaults(`${env}-data`);
  const total = empty();

  for (const doc of docs) {
    const spec = doc.spec ?? {};
    switch (doc.kind) {
      case 'StatefulSet': {
        // One pod at a time is replaced, the old one first: no surge.
        const template = spec['template'] as { spec: PodSpec };
        add(total, podCharge(template.spec, defaults), Number(spec['replicas'] ?? 1));
        break;
      }
      case 'Deployment': {
        const template = spec['template'] as { spec: PodSpec };
        const replicas = Number(spec['replicas'] ?? 1);
        // The default RollingUpdate surge is 25% of the replicas, rounded up.
        add(total, podCharge(template.spec, defaults), replicas + Math.ceil(replicas * 0.25));
        break;
      }
      case 'Job': {
        add(total, podCharge((spec['template'] as { spec: PodSpec }).spec, defaults), 1);
        break;
      }
      case 'CronJob': {
        const job = spec['jobTemplate'] as { spec: { template: { spec: PodSpec } } };
        add(total, podCharge(job.spec.template.spec, defaults), 1);
        break;
      }
      case 'Cluster': {
        // CloudNativePG: `instances` pods of `resources`, each with the Barman
        // plugin's sidecar, whose resources live on the ObjectStore.
        const store = docs.find((d) => d.kind === 'ObjectStore');
        const sidecar = (
          store?.spec?.['instanceSidecarConfiguration'] as { resources?: Resources } | undefined
        )?.resources;
        const pod: PodSpec = {
          containers: [
            { name: 'postgres', resources: spec['resources'] as Resources },
            ...(sidecar === undefined ? [] : [{ name: 'plugin-barman-cloud', resources: sidecar }]),
          ],
        };
        add(total, podCharge(pod, defaults), Number(spec['instances'] ?? 1));
        break;
      }
      default:
        break;
    }
  }

  // OpenSearch is a Helm release (02-deploy.sh), so the overlay does not render
  // it: the environment's values file wins over the shared one, as in `helm
  // upgrade --values shared --values env`.
  const shared = parse(readFileSync(resolve(data, 'values/opensearch.values.yaml'), 'utf8')) as {
    replicas: number;
    resources: Resources;
  };
  const overrides = parse(
    readFileSync(resolve(data, `values/opensearch.${env}.values.yaml`), 'utf8'),
  ) as {
    replicas?: number;
    resources?: Resources;
  };
  add(
    total,
    podCharge(
      { containers: [{ name: 'opensearch', resources: overrides.resources ?? shared.resources }] },
      defaults,
    ),
    overrides.replicas ?? shared.replicas,
  );
  return total;
}

describe('data-plane quotas (TASK-108q)', () => {
  it.each(['staging', 'prod'] as const)('%s-data holds every pod at once', (env) => {
    const need = peak(env);
    const hard = (quotas.find(
      (d) => d.kind === 'ResourceQuota' && d.metadata?.namespace === `${env}-data`,
    )?.spec?.['hard'] ?? {}) as Record<string, string>;

    for (const key of QUANTITIES) {
      expect(need[key], `${env}-data ${key}`).toBeLessThanOrEqual(amount(key, hard[key] ?? '0'));
    }
    expect(need.pods, `${env}-data pods`).toBeLessThanOrEqual(Number(hard['pods'] ?? 0));
  });

  it.each([
    ['staging', 23.05],
    // One store of each on the EC2 host (ADR-178): no Sentinel, no HAProxy, one jmx-exporter.
    ['prod', 12.05],
  ] as const)(
    '%s-data peaks at the limits.cpu 10-quotas.yaml records (%s), every sidecar and exporter it runs included',
    (env, recorded) => {
      // TASK-108r raised each Sentinel 100m -> 500m (+1.2 per namespace), and
      // TASK-108z each Cassandra jmx-exporter 200m -> 1 CPU (+2.4). TASK-169f
      // raised redis-haproxy 200m -> 500m (2 replicas + 1 surge: +0.9) and each
      // redis-exporter 100m -> 250m (3 pods: +0.45). TASK-235's offsite-mirror
      // CronJob adds 500m to both. The quota file's table
      // states these peaks; this keeps the table honest.
      expect(peak(env)['limits.cpu']).toBeCloseTo(recorded, 6);
    },
  );

  it('gives staging Cassandra two CPUs, as prod has', () => {
    const render = spawnSync('kubectl', ['kustomize', resolve(data, 'overlays/staging/data')], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const set = docsOf(render.stdout).find(
      (d) => d.kind === 'StatefulSet' && d.metadata?.name === 'cassandra',
    );
    const containers =
      (set?.spec?.['template'] as { spec: PodSpec } | undefined)?.spec.containers ?? [];
    const cassandra = containers.find((container) => container.name === 'cassandra');
    expect(cassandra?.resources?.limits?.cpu).toBe('2');
    // Memory and heap unchanged (the overlay's TASK-108q note has the arithmetic).
    expect(cassandra?.resources?.limits?.memory).toBe('1536Mi');
  });
});
