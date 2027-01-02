/**
 * `infra/helm/jeiger`'s values, checked against the code they configure.
 *
 * The chart declares, per deployable, the NAMES of the environment variables it
 * needs — `configKeys`, `runtimeKeys`, `secretKeys` — and derives the values in
 * `templates/_helpers.tpl`. That split exists so this file can exist: the lists
 * are the contract between `packages/config`'s `ENV_SCHEMAS` and the manifests,
 * and a contract nothing checks is a convention.
 *
 * The failures it catches are all of the same shape — invisible until a pod
 * refuses to start, and then reported as somebody else's problem:
 *
 *   · a variable added to a deployable's schema and forgotten in the chart
 *     (zod rejects the environment at boot, and the message is about zod);
 *   · a Stripe key handed to the indexer (nothing fails; the blast radius of a
 *     compromised search worker quietly grew);
 *   · a secret written into a ConfigMap (nothing fails; `kubectl get cm -o yaml`
 *     now prints it, and so does `helm template` in a CI log);
 *   · a queue added by a later prompt with no worker scaling on it (nothing
 *     fails; the backlog just never drains any faster);
 *   · `jeiger.com/data-client` missing from a pod (every store call times out,
 *     and it looks like the database).
 *
 * It runs on every `pnpm test` and needs neither Helm nor a cluster: it reads
 * the values files as YAML. `infra/helm/jeiger/verify.sh` and the `helm` CI job
 * do the half that needs Helm.
 *
 * Lives in `apps/api/test/infra/` beside `dockerfiles.test.ts` and
 * `workflows.test.ts`, which assert on `infra/` and `.github/` from here for the
 * same reason: the API is the only workspace with a test runner that walks the
 * repository.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENV_SCHEMAS, type Deployable } from '@jeiger/config';
import { RPS_ROOM_ROUTING_PARAM, configKey } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import type { ZodType } from 'zod';

import { indexName, indexPattern, SEARCH_INDEXES } from '../../src/infra/opensearch/index-names.js';
import { QUEUE_NAMES } from '../../src/infra/queue/queue.constants.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const chartDir = resolve(repoRoot, 'infra/helm/jeiger');

interface ChartDeployable {
  readonly enabled: boolean;
  readonly kind: 'api' | 'web' | 'worker' | 'game';
  readonly role: string;
  readonly opensearchRole?: string;
  readonly port: number;
  readonly labels: { readonly public: boolean; readonly dataClient: boolean };
  readonly autoscaling: { readonly mode: 'hpa' | 'keda' | 'none' };
  readonly cspReportOnly?: boolean;
  readonly queues: readonly string[];
  readonly configKeys?: readonly string[];
  readonly runtimeKeys?: readonly string[];
  readonly secretKeys?: readonly string[];
  readonly secretName: string;
}

interface ChartValues {
  readonly deployables: Record<string, ChartDeployable>;
  readonly keda: { readonly queueKeyPrefix: string };
  readonly storeCa: { readonly image: string };
}

const values = parse(readFileSync(resolve(chartDir, 'values.yaml'), 'utf8')) as ChartValues;
const deployables = Object.entries(values.deployables);

/** Every template and values file, as raw text, for the whole-chart sweeps. */
const chartFiles = [
  'values.yaml',
  'values-staging.yaml',
  'values-prod.yaml',
  'templates/_helpers.tpl',
  'templates/configmap.yaml',
  'templates/deployment.yaml',
  'templates/hpa.yaml',
  'templates/ingress.yaml',
  'templates/media-origin.yaml',
  'templates/migrations-job.yaml',
  'templates/pdb.yaml',
  'templates/scaledobject.yaml',
  'templates/service.yaml',
  'templates/seed-job.yaml',
  'templates/serviceaccount.yaml',
  'templates/store-ca-job.yaml',
  'templates/tests/readiness.yaml',
].map((name) => [name, readFileSync(resolve(chartDir, name), 'utf8')] as const);

/**
 * The keys a deployable's schema will not accept as absent.
 *
 * Asked of zod rather than read off the source, so `.optional()`, `.default()`
 * and a field that became optional inside a nested refinement are all answered
 * by the thing that actually validates at boot.
 */
function requiredKeys(schema: ZodType): Set<string> {
  const shape = (schema as unknown as { shape: Record<string, ZodType> }).shape;
  return new Set(
    Object.entries(shape)
      .filter(([, field]) => !field.safeParse(undefined).success)
      .map(([key]) => key),
  );
}

function declaredKeys(schema: ZodType): Set<string> {
  const shape = (schema as unknown as { shape: Record<string, ZodType> }).shape;
  return new Set(Object.keys(shape));
}

/**
 * Keys written with the `secret()` helper in `env.schema.ts`, read off the
 * source.
 *
 * There is no way to ask zod this — `secret()` is `z.string().min(1)` and so
 * are a dozen harmless values. The source is the only place the *intent* is
 * recorded, which is exactly why it is worth asserting against.
 */
const secretDeclaredKeys = new Set(
  [
    ...readFileSync(resolve(repoRoot, 'packages/config/src/env.schema.ts'), 'utf8').matchAll(
      /^\s{2}([A-Z][A-Z0-9_]*):\s*secret\(\)/gmu,
    ),
  ].map(([, key]) => key ?? ''),
);

/**
 * Values that carry a credential without being declared with `secret()`.
 *
 * Two connection URLs with the password inline, and the S3 access key id, which
 * is half of a credential pair and is sealed alongside its other half in
 * `media-object-credentials`. They are listed rather than detected because
 * "this string contains a password" is not something a schema can be asked.
 */
const CREDENTIAL_BEARING_KEYS = new Set(['DATABASE_URL', 'REDIS_URL', 'S3_ACCESS_KEY_ID']);

/**
 * Queues with no worker draining them, and the prompt that will add one.
 *
 * Listed rather than ignored: the point of the sweep below is that a queue
 * added later cannot go unnoticed, and an unexplained gap is exactly what would
 * go unnoticed.
 */
const UNCLAIMED_QUEUES = new Map([
  ['reminder', 'P60 · TASK-060 (RPS and event reminders)'],
  ['game-forfeit', 'P58 · TASK-058 (RPS cycle deadlines)'],
]);

describe('helm chart — environment contract', () => {
  it.each(deployables)('%s declares every variable its schema requires', (name, d) => {
    const schema = ENV_SCHEMAS[name as Deployable];
    expect(schema, `${name} is not a key of ENV_SCHEMAS`).toBeDefined();

    const declared = new Set([...(d.configKeys ?? []), ...(d.secretKeys ?? [])]);
    const missing = [...requiredKeys(schema)].filter((key) => !declared.has(key)).toSorted();

    expect(missing, `${name} would fail its own schema validation at boot`).toEqual([]);
  });

  it.each(deployables)('%s declares nothing its schema does not have', (name, d) => {
    const known = declaredKeys(ENV_SCHEMAS[name as Deployable]);
    const unknown = [...(d.configKeys ?? []), ...(d.secretKeys ?? [])]
      .filter((key) => !known.has(key))
      .toSorted();

    expect(unknown, `${name} is handed configuration it never reads`).toEqual([]);
  });

  it.each(deployables)('%s keeps runtimeKeys out of the application schema', (name, d) => {
    // `runtimeKeys` is for variables the Node runtime reads — NODE_EXTRA_CA_CERTS
    // — and the separation is only meaningful if an application variable cannot
    // be filed there to dodge the two checks above.
    const known = declaredKeys(ENV_SCHEMAS[name as Deployable]);
    const misfiled = (d.runtimeKeys ?? []).filter((key) => known.has(key)).toSorted();

    expect(misfiled, `${name} files an application variable under runtimeKeys`).toEqual([]);
  });

  it.each(deployables)('%s puts no credential in a ConfigMap', (name, d) => {
    const leaked = (d.configKeys ?? [])
      .filter((key) => secretDeclaredKeys.has(key) || CREDENTIAL_BEARING_KEYS.has(key))
      .toSorted();

    expect(leaked, `${name} would publish these in \`kubectl get configmap -o yaml\``).toEqual([]);
  });

  it('every key declared with secret() somewhere is a secretKey wherever it is used', () => {
    // The converse sweep: a value the schema marks secret must never appear in a
    // `configKeys` list for ANY deployable, not merely for the one being read.
    const offenders = deployables.flatMap(([name, d]) =>
      (d.configKeys ?? [])
        .filter((key) => secretDeclaredKeys.has(key))
        .map((key) => `${name}.${key}`),
    );

    expect(offenders).toEqual([]);
    // And the extraction worked at all — an empty set would make the sweep
    // above vacuously true if `secret()` were ever renamed.
    expect(secretDeclaredKeys.size).toBeGreaterThan(8);
  });
});

describe('helm chart — the CSP rollback (TASK-109a2)', () => {
  const helpers = chartFiles.find(([name]) => name === 'templates/_helpers.tpl')?.[1] ?? '';

  it('gives every web deployable the switch, off, and no other deployable one', () => {
    // The enforced CSP's rollback is a values change released through
    // deploy.yml (PRD §12 q118): the prod operator has no cluster write.
    for (const [name, d] of deployables) {
      if (d.kind === 'web') {
        expect(d.cspReportOnly, `${name} ships enforcing`).toBe(false);
      } else {
        expect(d.cspReportOnly, `${name} sends no CSP`).toBeUndefined();
      }
    }
  });

  it('writes the key only when the value is set, and only for a web deployable', () => {
    expect(helpers).toMatch(/\{\{- if \$d\.cspReportOnly \}\}\s*\{\{- if ne \$d\.kind "web" \}\}/u);
    expect(helpers).toContain('CSP_REPORT_ONLY: "true"');
  });

  it('renders no rollback in either environment by default', () => {
    for (const env of ['staging', 'prod']) {
      const snapshot = readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8');
      expect(snapshot, env).not.toContain('CSP_REPORT_ONLY');
    }
  });
});

describe('helm chart — a TLS key the mobile pins survive (TASK-109a3)', () => {
  it('keeps every ingress certificate on one key across renewals', () => {
    // The app pins the leaf SPKI for `jeiger.com` and its subdomains, and
    // cert-manager >= v1.18 defaults to `rotationPolicy: Always` — a new key at
    // every renewal, and every pinned build broken at the first one.
    for (const env of ['staging', 'prod']) {
      const ingresses = parseAllDocuments(
        readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8'),
      )
        .map(
          (doc) =>
            doc.toJS() as {
              kind?: string;
              metadata?: { name?: string; annotations?: Record<string, string> };
            } | null,
        )
        .filter((doc) => doc?.kind === 'Ingress');
      expect(ingresses.length, env).toBeGreaterThan(0);
      for (const ingress of ingresses) {
        const annotations = ingress?.metadata?.annotations ?? {};
        const name = `${env}/${ingress?.metadata?.name ?? '?'}`;
        expect(annotations['cert-manager.io/private-key-rotation-policy'], name).toBe('Never');
        expect(annotations['cert-manager.io/private-key-algorithm'], name).toBe('RSA');
        expect(annotations['cert-manager.io/private-key-size'], name).toBe('2048');
      }
    }
  });
});

describe('helm chart — the edge geo headers are blanked (TASK-169c, q1253)', () => {
  // Nothing in front of the controller sets them (nginx-direct, no Cloudflare),
  // so a value that reaches a pod is the client's claim of a country:
  // `CF-IPCountry: US` unlocked a country-targeted flag on prod (2026-10-25).
  const geoDefault = configKey('geo.ip_headers')?.default as Record<string, string> | undefined;
  const expected = [...Object.values(geoDefault ?? {}), 'x-jeiger-country'].toSorted();

  it('reads the names from the catalogue', () => {
    expect(Object.keys(geoDefault ?? {}).length).toBe(5);
  });

  it('blanks them on every app Ingress, in both environments', () => {
    for (const env of ['staging', 'prod']) {
      const ingresses = parseAllDocuments(
        readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8'),
      )
        .map(
          (doc) =>
            doc.toJS() as {
              kind?: string;
              metadata?: { name?: string; annotations?: Record<string, string> };
            } | null,
        )
        // media-origin serves stored objects and reads no header (its own template).
        .filter((doc) => doc?.kind === 'Ingress' && doc.metadata?.name !== 'media-origin');
      expect(ingresses.map((doc) => doc?.metadata?.name).toSorted(), env).toEqual([
        'api-core',
        'colyseus',
        'web-admin',
        'web-business',
        'web-consumer',
      ]);
      for (const ingress of ingresses) {
        const name = `${env}/${ingress?.metadata?.name ?? '?'}`;
        const value = ingress?.metadata?.annotations?.['nginx.org/proxy-set-headers'] ?? '';
        const entries = value.split(',');
        // `Name:` and nothing after it: `proxy_set_header Name "";`, not sent on.
        expect(
          entries.every((entry) => /^[A-Za-z-]+:$/u.test(entry)),
          `${name}: ${value}`,
        ).toBe(true);
        expect(entries.map((entry) => entry.slice(0, -1).toLowerCase()).toSorted(), name).toEqual(
          expected,
        );
      }
    }
  });
});

describe('helm chart — autoscaling', () => {
  it('claims every BullMQ queue exactly once, or names the prompt that will', () => {
    const claims = new Map<string, string[]>();
    for (const [name, d] of deployables) {
      for (const queue of d.queues) {
        claims.set(queue, [...(claims.get(queue) ?? []), name]);
      }
    }

    const unknown = [...claims.keys()]
      .filter((queue) => !(QUEUE_NAMES as readonly string[]).includes(queue))
      .toSorted();
    expect(unknown, 'the chart scales on a queue that does not exist').toEqual([]);

    const doubled = [...claims.entries()]
      .filter(([, owners]) => owners.length > 1)
      .map(([queue, owners]) => `${queue} -> ${owners.join(', ')}`);
    expect(doubled, 'two deployables would scale on the same backlog').toEqual([]);

    const unclaimed = QUEUE_NAMES.filter(
      (queue) => !claims.has(queue) && !UNCLAIMED_QUEUES.has(queue),
    ).toSorted();
    expect(
      unclaimed,
      'add these to a worker’s `queues` list, or to UNCLAIMED_QUEUES with the prompt that will',
    ).toEqual([]);

    // And the exemption list cannot outlive its reason: once a prompt lands and
    // claims its queue, the entry here has to go.
    const stale = [...UNCLAIMED_QUEUES.keys()].filter((queue) => claims.has(queue)).toSorted();
    expect(stale, 'these queues are claimed now; remove them from UNCLAIMED_QUEUES').toEqual([]);
  });

  it('gives every KEDA-scaled deployable at least one queue', () => {
    const empty = deployables
      .filter(([, d]) => d.autoscaling.mode === 'keda' && d.queues.length === 0)
      .map(([name]) => name);

    expect(empty, 'a ScaledObject with only a cpu trigger is an HPA with extra steps').toEqual([]);
  });

  it('scales no deployable that has no queue and no request traffic', () => {
    // The inverse: a worker left on `hpa` would be scaled by a signal that does
    // not describe its work at all.
    const wrong = deployables
      .filter(([, d]) => d.kind === 'worker' && d.autoscaling.mode === 'hpa')
      .map(([name]) => name);

    expect(wrong, 'a worker’s CPU is not its backlog — use mode `keda`').toEqual([]);
  });

  it('uses BullMQ’s own key prefix', () => {
    // `jeiger:bull:<queue>:wait`. A prefix invented here would produce a scaler
    // that reads a list nothing writes: always zero, never scaling, never
    // erroring.
    expect(values.keda.queueKeyPrefix).toBe('jeiger:bull');
  });
});

/** Kubernetes CPU and memory quantities, as the chart writes them, in cores and MiB. */
const cpu = (v: string): number => (v.endsWith('m') ? Number(v.slice(0, -1)) / 1000 : Number(v));
const memoryMi = (v: string): number => {
  const units: Record<string, number> = { Ki: 1 / 1024, Mi: 1, Gi: 1024 };
  const unit = v.slice(-2);
  if (!(unit in units)) throw new Error(`unexpected memory quantity ${v}`);
  return Number(v.slice(0, -2)) * (units[unit] ?? 0);
};

describe('helm chart — a release fits its namespace quota (TASK-108p)', () => {
  // `maxUnavailable: 0, maxSurge: 1` on all eight, rolled at once: a release
  // needs every deployable's replicas PLUS one surge pod, and the replicas are
  // wherever the autoscalers left them, not their floor. Staging's
  // `limits.cpu` was exactly floor + surge, so one replica above a floor was
  // enough to refuse surge pods — what v0.6.0-rc.6's three web Deployments
  // ("Progress deadline exceeded") point to.
  type Quantities = { cpu: number; memory: number };
  interface K8sDoc {
    kind?: string;
    metadata?: { name?: string; namespace?: string };
    spec?: Record<string, unknown>;
  }
  const docsOf = (text: string): K8sDoc[] =>
    parseAllDocuments(text)
      .map((doc) => doc.toJS() as K8sDoc | null)
      .filter((doc): doc is K8sDoc => doc !== null);

  /** Requests and limits of the whole release at each deployable's ceiling, plus one surge pod each. */
  const peak = (env: string): { requests: Quantities; limits: Quantities; pods: number } => {
    const docs = docsOf(readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8'));
    const ceiling = new Map<string, number>();
    for (const doc of docs) {
      const spec = doc.spec as {
        scaleTargetRef?: { name: string };
        maxReplicas?: number;
        maxReplicaCount?: number;
      };
      if (doc.kind === 'HorizontalPodAutoscaler' || doc.kind === 'ScaledObject') {
        ceiling.set(
          spec.scaleTargetRef?.name ?? '?',
          spec.maxReplicas ?? spec.maxReplicaCount ?? 0,
        );
      }
    }
    const total = { requests: { cpu: 0, memory: 0 }, limits: { cpu: 0, memory: 0 }, pods: 0 };
    for (const doc of docs.filter((d) => d.kind === 'Deployment')) {
      const name = doc.metadata?.name ?? '?';
      const spec = doc.spec as {
        replicas?: number;
        template: {
          spec: {
            containers: {
              resources: Record<'requests' | 'limits', Record<'cpu' | 'memory', string>>;
            }[];
          };
        };
      };
      const pods = (ceiling.get(name) ?? spec.replicas ?? 0) + 1;
      expect(pods, `${env}/${name} has a replica count`).toBeGreaterThan(1);
      total.pods += pods;
      for (const { resources } of spec.template.spec.containers) {
        for (const kind of ['requests', 'limits'] as const) {
          total[kind].cpu += pods * cpu(resources[kind].cpu);
          total[kind].memory += pods * memoryMi(resources[kind].memory);
        }
      }
    }
    return total;
  };
  const quota = (env: string): Record<string, string> => {
    const doc = docsOf(
      readFileSync(resolve(repoRoot, 'infra/k8s/bootstrap/manifests/10-quotas.yaml'), 'utf8'),
    ).find(
      (d) =>
        d.kind === 'ResourceQuota' &&
        d.metadata?.namespace === env &&
        d.metadata.name === 'compute',
    );
    return (doc?.spec as { hard: Record<string, string> } | undefined)?.hard ?? {};
  };

  it('holds every autoscaler at its ceiling plus a surge pod each, in limits, in both environments', () => {
    // Limits are not reservations (10-quotas.yaml's header), so nothing is
    // gained by a `limits.*` ceiling a release can hit.
    for (const env of ['staging', 'prod']) {
      const { limits } = peak(env);
      const hard = quota(env);
      expect(limits.cpu, `${env} limits.cpu`).toBeLessThanOrEqual(cpu(hard['limits.cpu'] ?? '0'));
      expect(limits.memory, `${env} limits.memory`).toBeLessThanOrEqual(
        memoryMi(hard['limits.memory'] ?? '0'),
      );
    }
  });

  it('holds it in pods too, with room for the hook and test pods (TASK-117e)', () => {
    // A `pods` count a release outgrows refuses the surge pod exactly as a CPU
    // limit does. Prod's peak was 62 against 60 before media-origin (two
    // replicas and a surge pod) made it 65; the two pre-install hooks and a
    // `helm test` pod run beside the roll.
    const HOOK_AND_TEST_PODS = 3;
    for (const env of ['staging', 'prod']) {
      const { pods } = peak(env);
      expect(pods + HOOK_AND_TEST_PODS, `${env} pods`).toBeLessThanOrEqual(
        Number(quota(env)['pods'] ?? '0'),
      );
    }
  });

  it('holds it in requests too in staging, where requests are not the autoscalers’ cap', () => {
    // prod's `requests.*` IS the cap, deliberately (values-prod.yaml), so a prod
    // release under a load that has reached it has no surge room — PRD §12 q1219.
    const { requests } = peak('staging');
    const hard = quota('staging');
    expect(requests.cpu).toBeLessThanOrEqual(cpu(hard['requests.cpu'] ?? '0'));
    expect(requests.memory).toBeLessThanOrEqual(memoryMi(hard['requests.memory'] ?? '0'));
  });

  it('replaces each pod in place in prod and surges in staging (ADR-178 §1, TASK-341)', () => {
    // The 16 GiB host does not hold a second copy of every app beside the
    // stores, so a prod release must add no pod; staging keeps the default.
    const strategies = (env: string): Set<string> =>
      new Set(
        docsOf(readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8'))
          .filter((d) => d.kind === 'Deployment')
          .map((d) => {
            const { rollingUpdate } = (
              d.spec as {
                strategy: { rollingUpdate: { maxSurge: number; maxUnavailable: number } };
              }
            ).strategy;
            return `${rollingUpdate.maxSurge}/${rollingUpdate.maxUnavailable}`;
          }),
      );
    expect(strategies('prod')).toEqual(new Set(['0/1']));
    expect(strategies('staging')).toEqual(new Set(['1/0']));
  });
});

describe('helm chart — NetworkPolicy labels', () => {
  // The two labels P36's policies select on. Getting either wrong produces a
  // failure that looks like the application: a pod without `public` is
  // unreachable through any Ingress, a pod without `data-client` times out on
  // every store call.
  const expectedPublic = ['api-core', 'colyseus', 'web-admin', 'web-business', 'web-consumer'];
  const expectedDataClient = [
    'api-core',
    'api-worker',
    'colyseus',
    'indexer',
    'notification-worker',
  ];

  it('marks exactly the five publicly reachable surfaces', () => {
    const actual = deployables
      .filter(([, d]) => d.labels.public)
      .map(([name]) => name)
      .toSorted();
    expect(actual).toEqual(expectedPublic);
  });

  it('marks exactly the five store clients', () => {
    const actual = deployables
      .filter(([, d]) => d.labels.dataClient)
      .map(([name]) => name)
      .toSorted();
    expect(actual).toEqual(expectedDataClient);
  });

  it('gives an Ingress only to a deployable that is publicly reachable', () => {
    const unreachable = deployables
      .filter(([, d]) => (d as unknown as { ingress: { enabled: boolean } }).ingress.enabled)
      .filter(([, d]) => !d.labels.public)
      .map(([name]) => name);

    expect(unreachable, 'an Ingress pointing at a pod the policy refuses').toEqual([]);
  });
});

describe('helm chart — the migration hook', () => {
  it('sets ALLOW_REMOTE_MIGRATIONS in the migration hook and nowhere else', () => {
    // `migration-target.guard.ts` refuses a non-local DATABASE_URL because that
    // variable is one stale shell export away from production. In-cluster the
    // host is correctly not local, so the escape hatch belongs to the one
    // workload that is an operator stating an intention.
    const carriers = chartFiles
      .filter(([, text]) => text.includes('ALLOW_REMOTE_MIGRATIONS'))
      .map(([name]) => name)
      .toSorted();

    // `_helpers.tpl` twice — `jeiger.migrationEnv` and, since P41, the seed
    // hook's `jeiger.seedEnv`, which needs the same escape hatch for the same
    // reason. The two Jobs reference the helpers rather than the variable, which
    // is why `seed-job.yaml` is not in this list: the sweep is over literal
    // occurrences, and the helpers are where the value is decided.
    expect(carriers).toEqual(['templates/_helpers.tpl', 'templates/migrations-job.yaml']);
  });

  it('runs the three migration entry points that exist in apps/api', () => {
    const [, job] = chartFiles.find(([name]) => name === 'templates/migrations-job.yaml') ?? [];
    const scripts = JSON.parse(
      readFileSync(resolve(repoRoot, 'apps/api/package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    // Each `command:` must name the same built file the corresponding pnpm
    // script runs, or the hook silently migrates nothing in a container that
    // exits 1 with "Cannot find module".
    for (const name of ['db:migrate', 'db:migrate:cql', 'db:migrate:search']) {
      const script = scripts.scripts[name];
      expect(script, `apps/api has no ${name} script`).toBeDefined();
      const entry = /(dist\/\S+\.js)/u.exec(script ?? '')?.[1];
      expect(entry, `${name} does not run a dist entry point`).toBeDefined();
      expect(job, `the migration hook does not run ${name} (${entry})`).toContain(entry);
    }
  });
});

describe('helm chart — the staging seed hook (P41 · TASK-041a)', () => {
  const seedJob = chartFiles.find(([name]) => name === 'templates/seed-job.yaml')?.[1] ?? '';

  it('is the only place STAGING_SEED_ALLOW is set', () => {
    // `staging-seed.guard.ts` has two independent refusals and this is the
    // second. A values file is one `--set` away from being wrong, so the
    // variable that says "yes, really" must belong to exactly one workload.
    // `name: STAGING_SEED_ALLOW` rather than a bare substring: three files
    // *mention* it in a comment explaining why they do not set it, and a sweep
    // that counted those would have to grow an exception list — which is how a
    // sweep stops meaning anything.
    const carriers = chartFiles
      .filter(([, text]) => text.includes('name: STAGING_SEED_ALLOW'))
      .map(([name]) => name)
      .toSorted();

    // Only `jeiger.seedEnv` sets it, and only `seed-job.yaml` uses that helper
    // — which the next assertion pins, so the pair is a real "nowhere else".
    expect(carriers).toEqual(['templates/_helpers.tpl']);
    const users = chartFiles
      .filter(([, text]) => text.includes('jeiger.seedEnv'))
      .map(([name]) => name)
      .toSorted();
    expect(users).toEqual(['templates/_helpers.tpl', 'templates/seed-job.yaml']);
  });

  it('runs the two seed entry points that exist in apps/api', () => {
    const scripts = JSON.parse(
      readFileSync(resolve(repoRoot, 'apps/api/package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    for (const name of ['db:seed', 'db:seed:staging']) {
      const script = scripts.scripts[name];
      expect(script, `apps/api has no ${name} script`).toBeDefined();
      const entry = /(dist\/\S+\.js)/u.exec(script ?? '')?.[1];
      expect(entry, `${name} does not run a dist entry point`).toBeDefined();
      expect(seedJob, `the seed hook does not run ${name} (${entry})`).toContain(entry);
    }
  });

  it('is off by default and in production, and on only in staging', () => {
    // The chart default is off, so a values file that forgets to say either way
    // gets the safe answer. `values-prod.yaml` says it out loud anyway, because
    // "the default happened to be right" is not a control anybody can audit.
    const read = (file: string): string => readFileSync(resolve(chartDir, file), 'utf8');
    expect(read('values.yaml')).toMatch(/^seed:\n  enabled: false$/mu);
    expect(read('values-prod.yaml')).toMatch(/^seed:\n  enabled: false$/mu);
    expect(read('values-staging.yaml')).toMatch(/^seed:\n  enabled: true$/mu);
  });

  it('renders nothing at all when it is off', () => {
    // `{{- if .Values.seed.enabled }}` wraps the whole file, so an environment
    // with the hook off has no Job, no ServiceAccount and — the one that
    // matters — no reference to a Secret that does not exist there.
    const prod = readFileSync(resolve(chartDir, 'snapshots/prod.yaml'), 'utf8');
    expect(prod).not.toContain('jeiger-seed');
    expect(prod).not.toContain('STAGING_SEED_SECRET');

    const staging = readFileSync(resolve(chartDir, 'snapshots/staging.yaml'), 'utf8');
    expect(staging).toContain('name: jeiger-seed');
    expect(staging).toContain('STAGING_SEED_SECRET');
  });

  it('refuses to render at all for a prod release', () => {
    // The third control, and the only one that acts before a Job exists:
    // `helm template … --set seed.enabled=true` against prod is a template
    // error. Executed in `infra/release/evidence/p41a-staging-seed.txt`; this
    // pins that the refusal is still wired to the environment rather than to a
    // values key somebody could flip.
    const helpers = chartFiles.find(([name]) => name === 'templates/_helpers.tpl')?.[1] ?? '';
    expect(helpers).toMatch(
      /jeiger\.seedEnv[\s\S]{0,200}?eq \(include "jeiger\.env" \$root\) "prod"/u,
    );
    expect(helpers).toMatch(/eq \(include "jeiger\.env" \$root\) "prod"[\s\S]{0,120}?\{\{- fail/u);
  });

  it('passes JEIGER_ENV rather than relying on NODE_ENV', () => {
    // `global.nodeEnv` is `production` in BOTH environments, so a guard keyed on
    // NODE_ENV would refuse the staging hook on every release. The chart's own
    // `global.env` is the signal that distinguishes them.
    const helpers = chartFiles.find(([name]) => name === 'templates/_helpers.tpl')?.[1] ?? '';
    // The whole line, not a substring: `- name: JEIGER_ENVIRONMENT` contains
    // `- name: JEIGER_ENV`, so a `toContain` here survives a rename that would
    // leave the guard reading an variable nothing sets. Mutation-tested.
    expect(helpers).toMatch(/^- name: JEIGER_ENV$/mu);

    const guard = readFileSync(
      resolve(repoRoot, 'apps/api/src/infra/staging-seed/staging-seed.guard.ts'),
      'utf8',
    );
    const code = guard.slice(guard.indexOf('const PRODUCTION_ENVIRONMENTS'));
    expect(code).toContain("env['JEIGER_ENV']");
    expect(code, 'the guard reads NODE_ENV again').not.toContain("env['NODE_ENV']");
  });

  it('is a post-install hook, not a gate', () => {
    // Deliberate: a release whose reference data is a minute late is a release.
    // A `pre-install` seeder would block a deploy on a fixture.
    const annotations = [...seedJob.matchAll(/^\s*helm\.sh\/hook: (.+)$/gmu)].map(
      ([, value]) => value,
    );
    expect(annotations.length).toBeGreaterThan(0);
    for (const value of annotations) {
      expect(value, 'a seed hook resource that gates the rollout').toBe(
        'post-install,post-upgrade',
      );
    }
  });
});

describe('helm chart — pinned images', () => {
  it('pins the kubectl image to the same digest infra/k8s/data uses', () => {
    // Two copies of a digest is two places to bump, and a skew between them is
    // invisible until one of them is the version that behaves differently.
    const versions = readFileSync(resolve(repoRoot, 'infra/k8s/data/versions.env'), 'utf8');
    const pinned = /KUBECTL_IMAGE="([^"]+)"/u.exec(versions)?.[1];

    expect(pinned).toBeDefined();
    expect(values.storeCa.image).toBe(pinned);
  });

  it('pins every image reference in the chart by digest', () => {
    // The application images are the exception and are named by tag: the tag is
    // the release being deployed and `deploy.yml` supplies it. Everything else
    // is somebody else's image and is pinned.
    const references = chartFiles.flatMap(([file, text]) =>
      [...text.matchAll(/^\s*image:\s*([a-z0-9][^\s{}]*)\s*$/gmu)].map(
        ([, image]) => [file, image ?? ''] as const,
      ),
    );

    expect(references.length).toBeGreaterThan(0);
    for (const [file, image] of references) {
      expect(image, `${file} pins ${image} by tag`).toMatch(/@sha256:[0-9a-f]{64}$/u);
    }
  });
});

describe('helm chart — ports', () => {
  it('gives every deployable the port its image exposes', () => {
    // `images.json` is the machine-readable copy of `infra/docker/README.md`'s
    // table and the port is baked into each image (`ENV PORT` in the web
    // Dockerfile, `EXPOSE` in the API one). A Service targeting a different one
    // is a set of endpoints that refuse every connection.
    const images = JSON.parse(
      readFileSync(resolve(repoRoot, 'infra/docker/images.json'), 'utf8'),
    ) as { name: string; port: number | null }[];

    for (const image of images) {
      const d = values.deployables[image.name];
      expect(d, `images.json names ${image.name} and the chart does not`).toBeDefined();
      if (image.port !== null) {
        expect(d?.port, `${image.name} port disagrees with images.json`).toBe(image.port);
      }
    }

    expect(Object.keys(values.deployables).toSorted()).toEqual(
      images.map((image) => image.name).toSorted(),
    );
  });
});

/** One rendered document by kind and name. */
function documentOf(yaml: string, kind: string, name: string): string {
  const found = yaml
    .split(/^---$/mu)
    .find((doc) => doc.includes(`kind: ${kind}\n`) && doc.includes(`\n  name: ${name}\n`));
  expect(found, `${kind}/${name} is rendered`).toBeDefined();
  return found ?? '';
}

describe('helm chart — the RPS room server (P59 · TASK-059)', () => {
  const rendered = ['prod', 'staging'].map(
    (env) => [env, readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8')] as const,
  );

  it.each(rendered)(
    '%s routes by the query parameter the clients send, not by a per-browser cookie',
    (_env, yaml) => {
      // Two players are two browsers; a sticky cookie pins each to *a* pod.
      // Only a hash on the game puts both on the pod holding the room.
      const ingress = documentOf(yaml, 'Ingress', 'colyseus');
      expect(ingress).toContain(
        `nginx.org/lb-method: "hash $arg_${RPS_ROOM_ROUTING_PARAM} consistent"`,
      );
      expect(ingress).not.toContain('sticky-cookie-services');
    },
  );

  it.each(rendered)('%s projects the public key alone into the room server', (_env, yaml) => {
    // The process that reports who won must not be able to mint a seat.
    const deployment = documentOf(yaml, 'Deployment', 'colyseus');
    expect(deployment).toMatch(/items:\n\s+- key: jwt\.pub\n\s+path: jwt\.pub\n/u);
    expect(deployment).not.toContain('jwt.key');
    expect(deployment).not.toContain('pii.key');
  });

  it('gives api-core and colyseus the same service-token secret key', () => {
    expect(values.deployables['api-core']?.secretKeys).toContain('GAME_SERVICE_TOKEN');
    expect(values.deployables['colyseus']?.secretKeys).toContain('GAME_SERVICE_TOKEN');
  });
});

describe('helm chart — the CMS revalidation push (P90b · TASK-090b)', () => {
  const rendered = ['prod', 'staging'].map(
    (env) => [env, readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8')] as const,
  );

  it.each(rendered)('%s gives web-consumer a headless Service over the same pods', (_env, yaml) => {
    // Next keeps `"use cache"` per server: a ClusterIP name reaches one pod at
    // random, so the push needs a name that answers every pod's address.
    const headless = documentOf(yaml, 'Service', 'web-consumer-pods');
    expect(headless).toContain('clusterIP: None');
    expect(headless).toContain('app.kubernetes.io/name: web-consumer\n');
    expect(documentOf(yaml, 'Service', 'web-consumer')).not.toContain('clusterIP: None');
  });

  it.each(rendered)('%s points api-worker at the headless name', (env, yaml) => {
    const config = documentOf(yaml, 'ConfigMap', 'api-worker');
    expect(config).toContain(
      `CMS_REVALIDATE_URL: "http://web-consumer-pods.${env}.svc.cluster.local:3000/api/revalidate"`,
    );
  });

  it('gives the signer and every verifier the same secret key', () => {
    expect(values.deployables['api-worker']?.secretKeys).toContain('CMS_REVALIDATE_SECRET');
    expect(values.deployables['web-consumer']?.secretKeys).toContain('CMS_REVALIDATE_SECRET');
  });

  it('relies on the app namespace admitting pod-to-pod traffic, which it does', () => {
    // No new NetworkPolicy was added for the push: `allow-intra-namespace`
    // already lets any pod in `prod`/`staging` reach any other. If that policy
    // is ever narrowed, api-worker → web-consumer needs an egress of its own.
    const policies = readFileSync(
      resolve(chartDir, '../../k8s/bootstrap/manifests/20-network-policies.yaml'),
      'utf8',
    );
    for (const namespace of ['prod', 'staging']) {
      const intra = policies
        .split(/^---$/mu)
        .find(
          (doc) =>
            doc.includes('name: allow-intra-namespace') &&
            doc.includes(`namespace: ${namespace}\n`),
        );
      expect(intra, `allow-intra-namespace in ${namespace}`).toBeDefined();
      expect(intra).toMatch(/egress:\n\s+- to:\n\s+- podSelector: \{\}/u);
      expect(intra).toMatch(/ingress:\n\s+- from:\n\s+- podSelector: \{\}/u);
    }
  });
});

describe('helm chart — the store-ca hook reads a key with a dot (TASK-096b)', () => {
  // kubectl's JSONPath splits on a dot even inside a quoted bracket, so
  // `{.data['ca.crt']}` answered nothing and the first staging install failed
  // "pg-jeiger-ca has no key 'ca.crt'". Checked in the Job's own image
  // (alpine/k8s 1.36.4): only an escaped dot reaches the key.
  const job = readFileSync(resolve(chartDir, 'templates/store-ca-job.yaml'), 'utf8');
  const fetchBody = /fetch\(\) \{\n([\s\S]*?)\n\s*\}/u.exec(job)?.[1] ?? '';

  it('asks JSONPath for the key with every dot escaped', () => {
    expect(fetchBody).toContain(`-o "jsonpath={.data['$key']}"`);
    expect(fetchBody).not.toContain(`{.data['$2']}`);
  });

  const hasSh = spawnSync('sh', ['-c', 'exit 0']).status === 0;
  it.skipIf(!hasSh)('escapes the dots of the key it is given', () => {
    const keyLine = fetchBody.split('\n').find((line) => line.trim().startsWith('key='));
    expect(keyLine).toBeDefined();
    // On stdin, not `-c`: a Windows command line loses a backslash on its way
    // into MSYS's sh, which would test the harness rather than the line.
    const run = spawnSync('sh', [], {
      input: [`set -- pg-jeiger-ca ca.crt.v2`, keyLine!.trim(), `printf %s "$key"`, ''].join('\n'),
      encoding: 'utf8',
    });
    expect(run.stdout).toBe(['ca', 'crt', 'v2'].join(String.fromCharCode(92) + '.'));
  });

  // rc.2 then failed one line later: `openssl: not found` (exit 127) — the
  // pinned alpine/k8s image has kubectl, sed, base64 and python3 (which links
  // OpenSSL) but no `openssl` binary. The certificate check is python's
  // public `ssl` API; the whole rendered script was run in that image with a
  // kubectl stand-in for the two cluster calls (TASK-096b).
  it('calls no openssl binary, and checks each file as an unexpired CA in python', () => {
    const script = /args:\n\s*- \|\n([\s\S]*?)\n\s*resources:/u.exec(job)?.[1] ?? '';
    expect(script).toContain('python3 -I -c');
    const commands = script
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    expect(
      commands.filter((line) => /^openssl\b|\|\s*openssl\b|\$\(openssl\b/u.test(line)),
    ).toEqual([]);
    expect(script).toContain('context.load_verify_locations(cafile=path)');
    expect(script).toContain('context.get_ca_certs()');
    expect(script).toContain('ssl.cert_time_to_seconds(authority["notAfter"]) < time.time()');
    // The program sits in single quotes in the shell: it may not contain one.
    const program = /python3 -I -c '([\s\S]*?)'\s+"\/tmp\/\$PG_FILE"/u.exec(script)?.[1];
    expect(program).toBeDefined();
    expect(program).not.toContain("'");
  });
});

// `*` matches any run of characters, as in an OpenSearch index pattern.
const globMatches = (pattern: string, name: string): boolean => {
  const [head = '', ...rest] = pattern.split('*');
  if (rest.length === 0) return pattern === name;
  const tail = rest.pop() ?? '';
  if (!name.startsWith(head)) return false;
  let at = head.length;
  for (const part of rest) {
    const found = name.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return name.length - tail.length >= at && name.endsWith(tail);
};

describe('helm chart — index names the OpenSearch roles grant (TASK-096b)', () => {
  // v0.6.0-rc.3's migration failed on staging: the chart named indexes
  // `jeiger_staging_…` while both roles grant `jeiger-*` and nothing else, so
  // `indices:admin/create` was refused 403. Every name each deployable will
  // create, alias or write must fall under its own user's role.
  const roles = parse(
    (
      parse(
        readFileSync(resolve(repoRoot, 'infra/k8s/data/values/opensearch.values.yaml'), 'utf8'),
      ) as {
        securityConfig: { config: { data: Record<string, string> } };
      }
    ).securityConfig.config.data['roles.yml'] ?? '',
  ) as Record<string, { index_permissions?: { index_patterns: string[] }[] }>;

  it.each(['staging', 'prod'] as const)('%s', (env) => {
    const docs = parseAllDocuments(readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8'))
      .map(
        (doc) =>
          doc.toJS() as {
            kind?: string;
            metadata?: { name?: string };
            data?: Record<string, string>;
          } | null,
      )
      .filter(
        (doc) => doc?.kind === 'ConfigMap' && doc.data?.['OPENSEARCH_INDEX_PREFIX'] !== undefined,
      );
    expect(docs.length).toBeGreaterThan(0);

    for (const doc of docs) {
      const prefix = doc!.data!['OPENSEARCH_INDEX_PREFIX']!;
      const user = doc!.data!['OPENSEARCH_USERNAME']!;
      const patterns = (roles[user]?.index_permissions ?? []).flatMap((p) => p.index_patterns);
      expect(patterns, `${doc!.metadata?.name}: no role named ${user}`).not.toEqual([]);
      for (const index of SEARCH_INDEXES) {
        const alias = indexName(prefix, index);
        for (const name of [
          alias,
          `${alias}-000001`,
          `${alias}-building`,
          indexPattern(prefix, index),
        ]) {
          expect(
            patterns.some((pattern) => globMatches(pattern, name)),
            `${doc!.metadata?.name} (${user}) cannot reach ${name}; its role grants ${patterns.join(', ')}`,
          ).toBe(true);
        }
      }
    }
  });
});

describe('helm chart — the api startup budget (TASK-108x)', () => {
  /**
   * Seconds from container start to the first 200 from `/health/live`, measured
   * on the api-core image under `--cpus=0.2`: staging's 200m request, which is
   * what a pod is guaranteed on a busy node. 47.8 s with the OpenTelemetry ESM
   * hook narrowed to the instrumented modules; 96 s before (TASK-108x,
   * docs/tasks/completed/TASK-108x.md). Re-measure and update this when boot changes shape.
   */
  const MEASURED_BOOT_AT_REQUEST_S = 48;

  interface Probe {
    periodSeconds?: number;
    failureThreshold?: number;
  }
  interface RenderedDeployment {
    kind?: string;
    metadata?: { name?: string };
    spec?: { template?: { spec?: { containers?: { startupProbe?: Probe }[] } } };
  }

  const apiNames = deployables.filter(([, d]) => d.kind === 'api').map(([name]) => name);

  it.each(['staging', 'prod'])(
    'gives every api deployable a startup budget of at least twice the measured boot (%s)',
    (environment) => {
      const rendered = parseAllDocuments(
        readFileSync(resolve(chartDir, `snapshots/${environment}.yaml`), 'utf8'),
      ).map((doc) => doc.toJS() as RenderedDeployment | null);

      expect(apiNames.length).toBeGreaterThan(0);
      for (const name of apiNames) {
        const deployment = rendered.find(
          (doc) => doc?.kind === 'Deployment' && doc.metadata?.name === name,
        );
        const probe = deployment?.spec?.template?.spec?.containers?.[0]?.startupProbe;
        const budget = (probe?.periodSeconds ?? 0) * (probe?.failureThreshold ?? 0);

        expect(budget, `${name} startupProbe budget`).toBe(120);
        expect(budget, `${name}: 2x the measured boot`).toBeGreaterThanOrEqual(
          2 * MEASURED_BOOT_AT_REQUEST_S,
        );
      }
    },
  );
});

describe('helm chart — the environment a metric says it came from (TASK-108z)', () => {
  it('names every Deployment environment as staging or prod, never NODE_ENV', () => {
    // Staging's api-worker reported deployment_environment_name="production":
    // otel.ts sets the attribute from NODE_ENV, which is production in both.
    // The chart's OTEL_RESOURCE_ATTRIBUTES now carries global.env, and the
    // SDK keeps the env detector's value (otel-resource.test.ts).
    for (const env of ['staging', 'prod']) {
      const deployments = parseAllDocuments(
        readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8'),
      )
        .map((doc) => doc.toJS() as Record<string, unknown> | null)
        .filter((doc) => doc?.['kind'] === 'Deployment') as {
        metadata: { name: string };
        spec: {
          template: { spec: { containers: { env?: { name: string; value?: string }[] }[] } };
        };
      }[];
      expect(deployments.length, env).toBeGreaterThan(0);
      for (const deployment of deployments) {
        // nginx (TASK-117e) runs no OpenTelemetry SDK, so it reports nothing.
        if (deployment.metadata.name === 'media-origin') continue;
        for (const container of deployment.spec.template.spec.containers) {
          const attributes = container.env?.find(
            (e) => e.name === 'OTEL_RESOURCE_ATTRIBUTES',
          )?.value;
          expect(attributes, `${env}/${deployment.metadata.name}`).toContain(
            `deployment.environment.name=${env}`,
          );
        }
      }
    }
  });
});

/** The text between two markers, which must both be present. */
const between = (text: string, open: string, close: string): string => {
  const start = text.indexOf(open);
  expect(start, open).toBeGreaterThanOrEqual(0);
  const end = text.indexOf(close, start + open.length);
  expect(end, close).toBeGreaterThan(start);
  return text.slice(start + open.length, end);
};

interface MediaDoc {
  kind?: string;
  metadata?: { name?: string; namespace?: string };
  spec?: unknown;
  data?: Record<string, string>;
}

const mediaDocsOf = (text: string): MediaDoc[] =>
  parseAllDocuments(text)
    .map((doc) => doc.toJS() as MediaDoc | null)
    .filter((doc): doc is MediaDoc => doc !== null);

const mediaNamed = (docs: MediaDoc[], kind: string) =>
  docs.find((doc) => doc.kind === kind && doc.metadata?.name === 'media-origin');

describe('helm chart — the media origin (TASK-117e)', () => {
  const rendered = (env: string): MediaDoc[] =>
    mediaDocsOf(readFileSync(resolve(chartDir, `snapshots/${env}.yaml`), 'utf8'));
  const cdnHost = (env: string) =>
    (
      parse(readFileSync(resolve(chartDir, `values-${env}.yaml`), 'utf8')) as {
        hosts: { cdn: string };
      }
    ).hosts.cdn;
  const mediaOrigin = (
    parse(readFileSync(resolve(chartDir, 'values.yaml'), 'utf8')) as {
      mediaOrigin: { image: string; allowFrom: string[]; cacheControl: string };
    }
  ).mediaOrigin;
  it.each(['staging', 'prod'])(
    'serves hosts.cdn from a pinned, unprivileged nginx in %s',
    (env) => {
      const docs = rendered(env);
      const deployment = mediaNamed(docs, 'Deployment') as
        | {
            spec: {
              replicas: number;
              template: {
                metadata: { labels: Record<string, string> };
                spec: {
                  securityContext: { runAsNonRoot: boolean };
                  containers: {
                    image: string;
                    securityContext: { readOnlyRootFilesystem: boolean };
                  }[];
                };
              };
            };
          }
        | undefined;
      expect(deployment, 'Deployment/media-origin').toBeDefined();
      // A budget keeps one pod, so it needs two; prod's one node runs one replica
      // and no budget (ADR-178 §2), and the template refuses a budget over one.
      const singleNode = env === 'prod';
      expect(deployment?.spec.replicas).toBe(singleNode ? 1 : 2);
      expect(mediaNamed(docs, 'PodDisruptionBudget') === undefined).toBe(singleNode);
      const pod = deployment?.spec.template;
      expect(pod?.metadata.labels['jeiger.com/public']).toBe('true');
      expect(pod?.metadata.labels['jeiger.com/media-origin']).toBe('true');
      // Not a data-client: that label opens every store, not MinIO's :9000.
      expect(pod?.metadata.labels['jeiger.com/data-client']).toBeUndefined();
      expect(pod?.spec.securityContext.runAsNonRoot).toBe(true);
      expect(pod?.spec.containers[0]?.securityContext.readOnlyRootFilesystem).toBe(true);
      expect(pod?.spec.containers[0]?.image).toBe(mediaOrigin.image);

      const ingress = JSON.stringify(mediaNamed(docs, 'Ingress'));
      expect(ingress).toContain(`"host":"${cdnHost(env)}"`);
      expect(ingress).toContain('"secretName":"media-origin-tls"');
    },
  );

  it.each(['staging', 'prod'])(
    'reads media-public/media/** only, with no credential, in %s',
    (env) => {
      const conf = mediaNamed(rendered(env), 'ConfigMap')?.data?.['nginx.conf'] ?? '';
      expect(conf).toContain(`server minio.${env}-data.svc.cluster.local:9000;`);
      expect(conf).toContain('location /media/ {');
      expect(conf).toContain('proxy_pass http://minio/media-public/media/;');
      expect(conf).toContain('if ($request_method !~ ^(GET|HEAD)$) {');
      expect(conf).toContain('return 405;');
      expect(conf).toContain('set $args "";');
      expect(conf).toContain('proxy_set_header Authorization "";');
      expect(conf).toContain('proxy_set_header Cookie "";');
      expect(conf).toContain(`200 "${mediaOrigin.cacheControl}";`);
      expect(conf).toContain('add_header X-Content-Type-Options nosniff always;');
      // The origin lock: every Cloudflare range admitted, everything else refused.
      const lock = between(conf, 'geo $media_from_allowed {', '}');
      expect(lock).toContain('default 0;');
      for (const cidr of mediaOrigin.allowFrom) expect(lock).toContain(`${cidr} 1;`);
      expect(conf).toContain('real_ip_header X-Real-IP;');
      expect(conf).toContain('return 403;');
    },
  );

  it('keeps the media host off jeiger.com, out of the pin-set, and in the phone builds', () => {
    // A Cloudflare-proxied host presents Cloudflare's certificate, and the app
    // pins jeiger.com with includeSubdomains (docs/ops/PLAN-public-media-cdn.md).
    const pinning = readFileSync(
      resolve(repoRoot, 'apps/mobile/plugins/with-tls-pinning.js'),
      'utf8',
    );
    const pinned = JSON.parse(
      between(pinning, 'const PINNED_HOSTS = ', ';').replaceAll("'", '"'),
    ) as string[];
    expect(pinned.length).toBeGreaterThan(0);
    const eas = JSON.parse(readFileSync(resolve(repoRoot, 'apps/mobile/eas.json'), 'utf8')) as {
      build: Record<string, { env?: Record<string, string> }>;
    };

    // TASK-226: no phone build points at staging (owner ruling 2026-10-31, no
    // staging); the store build and the sideloaded preview both read prod's.
    for (const [env, profile] of [
      ['prod', 'production'],
      ['prod', 'preview'],
    ] as const) {
      const host = cdnHost(env);
      for (const pin of [...pinned, 'jeiger.com']) {
        expect(host === pin || host.endsWith(`.${pin}`), `${host} is under ${pin}`).toBe(false);
      }
      expect(eas.build[profile]?.env?.['EXPO_PUBLIC_CDN_URL']).toBe(`https://${host}`);
    }
  });

  it('opens MinIO :9000 to the media origin alone, in each environment', () => {
    const policies = mediaDocsOf(
      readFileSync(
        resolve(chartDir, '../../k8s/bootstrap/manifests/20-network-policies.yaml'),
        'utf8',
      ),
    );
    for (const env of ['prod', 'staging']) {
      const policy = (name: string, namespace: string) =>
        policies.find((p) => p.metadata?.name === name && p.metadata.namespace === namespace);
      expect(policy('allow-media-origin-to-minio', env), `egress in ${env}`).toMatchObject({
        spec: {
          podSelector: { matchLabels: { 'jeiger.com/media-origin': 'true' } },
          egress: [
            {
              to: [
                {
                  namespaceSelector: {
                    matchLabels: { 'jeiger.com/env': env, 'jeiger.com/tier': 'data' },
                  },
                  podSelector: { matchLabels: { 'app.kubernetes.io/name': 'minio' } },
                },
              ],
              ports: [{ protocol: 'TCP', port: 9000 }],
            },
          ],
        },
      });
      expect(
        policy('allow-from-media-origin', `${env}-data`),
        `ingress in ${env}-data`,
      ).toMatchObject({
        spec: {
          podSelector: { matchLabels: { 'app.kubernetes.io/name': 'minio' } },
          ingress: [
            {
              from: [
                {
                  namespaceSelector: {
                    matchLabels: { 'jeiger.com/env': env, 'jeiger.com/tier': 'app' },
                  },
                  podSelector: { matchLabels: { 'jeiger.com/media-origin': 'true' } },
                },
              ],
              ports: [{ protocol: 'TCP', port: 9000 }],
            },
          ],
        },
      });
    }
  });

  it('grants anonymous GetObject on media-public/media/* and nothing else', () => {
    const script = readFileSync(
      resolve(repoRoot, 'infra/k8s/data/base/minio/provision.sh'),
      'utf8',
    ).replaceAll('\r\n', '\n');
    const body = between(
      script,
      "cat > /tmp/policy-media-public-anonymous.json <<'JSON'\n",
      '\nJSON\n',
    );
    expect(JSON.parse(body)).toEqual({
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Principal: { AWS: ['*'] },
          Action: ['s3:GetObject'],
          Resource: ['arn:aws:s3:::media-public/media/*'],
        },
      ],
    });
    // Applied to media-public alone, after every bucket was set to none.
    const applied = script.split('\n').filter((line) => line.startsWith('mc anonymous set-json '));
    expect(applied).toEqual([
      'mc anonymous set-json /tmp/policy-media-public-anonymous.json "$alias_name/media-public"',
    ]);
    expect(script.indexOf('mc anonymous set none')).toBeLessThan(
      script.indexOf('mc anonymous set-json'),
    );
  });
});
