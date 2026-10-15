/**
 * TASK-108t · what a data-plane deploy applies, and what it may roll.
 *
 * The 2026-10-14 staging-data apply was meant for Cassandra and also rolled
 * OpenSearch, because `values/opensearch.values.yaml` had changed since the last
 * apply and nobody diffed `values/`; Helm's 10-minute `--rollback-on-failure`
 * then rolled the three OpenSearch nodes a second time. So:
 *
 *  - an export knows its commit (`SOURCE_COMMIT`, filled by `git archive`'s
 *    export-subst), and `02-deploy.sh` stamps it on the namespace — the overlay
 *    once applied, OpenSearch only once its release succeeded;
 *  - `--skip-opensearch` leaves the release alone;
 *  - OpenSearch's upgrade waits 30 minutes and never rolls itself back, while
 *    every other `helm_install` caller keeps the old behaviour.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const repo = resolve(import.meta.dirname, '../../../..');
const read = (path: string): string =>
  readFileSync(resolve(repo, path), 'utf8').replaceAll('\r\n', '\n');
const deploy = read('infra/k8s/data/02-deploy.sh');
const lib = read('infra/k8s/data/lib.sh');
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;

/** Runs a bash snippet on stdin (a Windows command line mangles `-c` arguments). */
function bash(script: string): string {
  const run = spawnSync('bash', [], { input: script, encoding: 'utf8', cwd: repo });
  return run.stdout.trim();
}

/** The text of one shell function, as the file defines it. */
function fn(source: string, name: string): string {
  const start = source.indexOf(`${name}() {`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('\n}\n', start) + 3);
}

describe('data-plane deploy provenance (TASK-108t)', () => {
  it('lets git archive write the exported commit into SOURCE_COMMIT', () => {
    expect(read('infra/k8s/data/SOURCE_COMMIT')).toBe('$Format:%H$\n');
    expect(read('.gitattributes')).toContain('infra/k8s/data/SOURCE_COMMIT export-subst');
  });

  it.skipIf(!hasBash)(
    'reads "<no value>" — a key absent from existing annotations — as never stamped',
    () => {
      const applied = fn(lib, 'applied_commit');
      const answer = (printed: string): string =>
        bash(
          `DATA_NS=staging-data\nkube() { printf '%s' '${printed}'; }\n${applied}\napplied_commit jeiger.com/data-applied-sha`,
        );
      expect(answer('<no value>')).toBe('');
      expect(answer('4b34c9b1')).toBe('4b34c9b1');
      expect(answer('')).toBe('');
    },
  );

  it('stamps the overlay after it is applied, and OpenSearch only after its release succeeds', () => {
    const overlayStamp = deploy.indexOf('stamp_applied "$DATA_APPLIED_ANNOTATION"');
    const step5 = deploy.indexOf("log '5. OpenSearch (Helm)'");
    const skipBranch = deploy.indexOf('if ((SKIP_OPENSEARCH)); then');
    const helm = deploy.indexOf('helm_install "$OPENSEARCH_RELEASE"');
    const openSearchStamp = deploy.indexOf('stamp_applied "$OPENSEARCH_APPLIED_ANNOTATION"');
    const noWait = deploy.indexOf('if ((!WAIT)); then');

    expect(overlayStamp).toBeGreaterThan(deploy.indexOf("log '3. applying the overlay'"));
    expect(overlayStamp).toBeLessThan(step5);
    expect(skipBranch).toBeGreaterThan(step5);
    expect(helm).toBeGreaterThan(skipBranch);
    expect(openSearchStamp).toBeGreaterThan(helm);
    // Both stamps happen with --no-wait too: they record what was applied.
    expect(openSearchStamp).toBeLessThan(noWait);
  });

  it('runs every 02-deploy.sh in the rolling procedures with --skip-opensearch', () => {
    // Step 5, the OpenSearch Helm upgrade, runs before --no-wait returns: on
    // 2026-10-15 a Cassandra roll's `--no-wait` apply rolled OpenSearch too, then
    // rolled it back (#53 review). A store's roll must not touch another store.
    const runbook = read('infra/k8s/data/docs/RUNBOOK.md');
    const sections = runbook.split('### ').filter((part) => part.startsWith('Rolling a change'));
    expect(sections).toHaveLength(2);
    const runs = sections
      .flatMap((section) => section.split('## ')[0]?.split('\n') ?? [])
      .filter(
        (line) => line.includes('02-deploy.sh staging') || line.includes('02-deploy.sh prod'),
      );
    expect(runs.length).toBeGreaterThanOrEqual(5);
    for (const line of runs) expect(line, line).toContain('--skip-opensearch');
  });

  it('skips the OpenSearch release and its wait with --skip-opensearch', () => {
    expect(deploy).toContain('--skip-opensearch) SKIP_OPENSEARCH=1 ;;');
    const wait = deploy.indexOf("log '   OpenSearch'");
    expect(deploy.lastIndexOf('if ((!SKIP_OPENSEARCH)); then', wait)).toBeGreaterThan(
      deploy.indexOf("log '6. waiting'"),
    );
  });
});

describe('require_held_roll (TASK-108u)', () => {
  // The guard 02-deploy.sh runs before it changes anything. kubectl is a stub:
  // $LIVE / $PLANNED are the live and dry-run pod templates, $REPLICAS and
  // $PARTITION the StatefulSet's, and every apply's arguments go to $CALLS.
  // The mechanism itself (a server-side dry-run filtered by labels, compared
  // with the live template) was proven on k3s v1.36.4.
  const guard = (
    env: Record<string, string>,
  ): { status: number | null; out: string; calls: string } => {
    const run = spawnSync('bash', [], {
      input: [
        'set -euo pipefail',
        'die() { printf "die: %s\\n" "$*" >&2; exit 1; }',
        'skip() { printf "skip: %s\\n" "$*"; }',
        'warn() { printf "warn: %s\\n" "$*" >&2; }',
        'hostpath() { printf "%s" "$1"; }',
        'DATA_NS=staging-data; OVERLAY_DIR=/overlay',
        'kube() {',
        '  case "$*" in',
        '    *"get statefulset"*"{.spec.template}"*) printf "%s" "$LIVE" ;;',
        '    *"get statefulset"*"{.spec.replicas}"*) printf "%s" "$REPLICAS" ;;',
        '    *"get statefulset"*"partition}"*) printf "%s" "$PARTITION" ;;',
        '    apply*) printf "%s\\n" "$*" >> "$CALLS"; printf "%s" "$PLANNED" ;;',
        '  esac',
        '}',
        fn(lib, 'require_held_roll'),
        "require_held_roll cassandra 'app.kubernetes.io/name=cassandra,app.kubernetes.io/component=database'",
        'echo PASSED',
      ].join('\n'),
      encoding: 'utf8',
      cwd: repo,
      env: {
        ...process.env,
        LIVE: '{"rev":"1"}',
        PLANNED: '{"rev":"1"}',
        REPLICAS: '3',
        PARTITION: '',
        ALLOW_UNHELD_ROLL: '0',
        CALLS: resolve(mkdtempSync(join(tmpdir(), 'guard-')), 'calls'),
        ...env,
      },
    });
    let calls = '';
    try {
      calls = readFileSync(String(env['CALLS'] ?? ''), 'utf8');
    } catch {
      calls = '';
    }
    return { status: run.status, out: `${run.stdout}${run.stderr}`, calls };
  };

  it.skipIf(!hasBash)('lets a first install through: nothing is deployed to roll', () => {
    const run = guard({ LIVE: '' });
    expect(run.out).toContain('not deployed yet');
    expect(run.out).toContain('PASSED');
  });

  it.skipIf(!hasBash)(
    'lets an unchanged pod template through, and asks with a server-side dry-run',
    () => {
      const calls = resolve(mkdtempSync(join(tmpdir(), 'guard-')), 'calls');
      const run = guard({ CALLS: calls });
      expect(run.out).toContain('pod template unchanged');
      expect(run.out).toContain('PASSED');
      const apply = readFileSync(calls, 'utf8');
      for (const flag of [
        '--server-side',
        '--dry-run=server',
        '--field-manager=jeiger-data',
        '-k /overlay',
      ]) {
        expect(apply, flag).toContain(flag);
      }
    },
  );

  it.skipIf(!hasBash)('lets a changed template through when the roll is held', () => {
    const run = guard({ PLANNED: '{"rev":"2"}', PARTITION: '3' });
    expect(run.out).toContain('held at partition 3 of 3');
    expect(run.out).toContain('PASSED');
  });

  it.skipIf(!hasBash)(
    'refuses a changed template that is not held, and prints the hold to set',
    () => {
      for (const partition of ['', '0', '2']) {
        const run = guard({ PLANNED: '{"rev":"2"}', PARTITION: partition });
        expect(run.status, `partition ${partition}`).toBe(1);
        expect(run.out).not.toContain('PASSED');
        expect(run.out).toContain('Nothing has been applied');
        expect(run.out).toContain(
          `kubectl -n staging-data patch statefulset cassandra --type merge -p '{"spec":{"updateStrategy":{"rollingUpdate":{"partition":3}}}}'`,
        );
      }
    },
  );

  it.skipIf(!hasBash)('rolls unheld only when told to, and says so', () => {
    const run = guard({ PLANNED: '{"rev":"2"}', PARTITION: '0', ALLOW_UNHELD_ROLL: '1' });
    expect(run.out).toContain('NOT held');
    expect(run.out).toContain('PASSED');
  });

  it('runs before 02-deploy.sh changes anything, for Cassandra and Redis', () => {
    const guarded = deploy.indexOf("log '1b. a quorum store rolls only under a partition hold'");
    expect(guarded).toBeGreaterThan(0);
    expect(guarded).toBeLessThan(
      deploy.indexOf("log '2. re-runnable Jobs are removed before the apply'"),
    );
    expect(deploy).toContain(
      'require_held_roll "$CASSANDRA_STS" \'app.kubernetes.io/name=cassandra,app.kubernetes.io/component=database\'',
    );
    expect(deploy).toContain(
      'require_held_roll "$REDIS_STS" \'app.kubernetes.io/name=redis,app.kubernetes.io/component=cache\'',
    );
    expect(deploy).toContain('--allow-unheld-roll) ALLOW_UNHELD_ROLL=1 ;;');
  });
});

describe('02-deploy.sh --opensearch-only (TASK-108v)', () => {
  // An OpenSearch window must not move another store, and a change waiting for a
  // Cassandra or Redis window must not ride along in it.
  const between = (from: string, to: string): string =>
    deploy.slice(deploy.indexOf(from), deploy.indexOf(to, deploy.indexOf(from)));

  it('parses the flag and refuses it beside --skip-opensearch', () => {
    expect(deploy).toContain('--opensearch-only) OPENSEARCH_ONLY=1 ;;');
    expect(deploy).toContain(
      "((OPENSEARCH_ONLY && SKIP_OPENSEARCH)) && die '--opensearch-only and --skip-opensearch contradict each other.'",
    );
  });

  it('skips the hold check, the Jobs, the overlay and the overlay stamp', () => {
    const gate = deploy.indexOf('if ((OPENSEARCH_ONLY)); then');
    const elseAt = deploy.indexOf('else', gate);
    const fiAt = deploy.indexOf('\nfi\n', elseAt);
    const skipped = deploy.slice(elseAt, fiAt);
    for (const step of [
      'require_held_roll "$CASSANDRA_STS"',
      "log '2. re-runnable Jobs are removed before the apply'",
      'kube apply --server-side',
      'stamp_applied "$DATA_APPLIED_ANNOTATION"',
    ]) {
      expect(skipped, step).toContain(step);
    }
    // ...and the OpenSearch release still runs after it, with its stamp.
    expect(deploy.indexOf('helm_install "$OPENSEARCH_RELEASE"')).toBeGreaterThan(fiAt);
    expect(deploy.indexOf('stamp_applied "$OPENSEARCH_APPLIED_ANNOTATION"')).toBeGreaterThan(fiAt);
  });

  it('waits only for OpenSearch', () => {
    const waits = between("log '6. waiting'", 'data stores are up');
    for (const other of [
      "log '   MinIO'",
      "log '   Cassandra'",
      "log '   Redis'",
      "log '   provisioning Jobs'",
    ]) {
      const at = waits.indexOf(other);
      expect(at, other).toBeGreaterThan(0);
      expect(waits.lastIndexOf('if ((!OPENSEARCH_ONLY)); then', at), other).toBeGreaterThanOrEqual(
        0,
      );
    }
    expect(waits).toContain("log '   OpenSearch'");
  });

  it('says only OpenSearch is up at the end of an --opensearch-only run', () => {
    // Prod operator's nit on #55: the other stores were not waited for.
    const end = deploy.slice(deploy.lastIndexOf('if ((OPENSEARCH_ONLY)); then'));
    expect(end).toContain('if ((OPENSEARCH_ONLY)); then');
    const [onlyBranch = '', otherBranch = ''] = end.split('\nelse\n');
    expect(onlyBranch).toContain('log "${JEIGER_ENV} OpenSearch is up.');
    expect(onlyBranch).not.toContain('data stores are up');
    expect(otherBranch).toContain('log "${JEIGER_ENV} data stores are up.');
  });
});

describe('RUNBOOK commands brick can run (TASK-108v review)', () => {
  // brick on jeiger-1 has no kubeconfig: kubectl is `sudo k3s kubectl`, and helm
  // needs the k3s kubeconfig passed in. A bare `helm -n …` in a brick block
  // reaches no cluster (prod operator, #55 review).
  const runbook = read('infra/k8s/data/docs/RUNBOOK.md');
  const H = 'h() { sudo KUBECONFIG=/etc/rancher/k3s/k3s.yaml helm "$@"; }';

  it('never runs a bare helm -n', () => {
    expect(runbook).not.toContain('helm -n');
  });

  it('defines h() wherever a section calls it', () => {
    const sections = runbook
      .split('\n### ')
      .filter((section) => section.includes('h -n $NS') || section.includes('h -n prod-data'));
    expect(sections.length).toBeGreaterThanOrEqual(2);
    for (const section of sections) expect(section.includes(H), section.slice(0, 60)).toBe(true);
  });

  it('judges the Redis after-check on restarts, +tilt and stall, not the percentage alone', () => {
    for (const piece of [
      '$1=="throttled_usec"',
      "grep -c '+tilt'",
      'restartCount',
      '(pct<1 || ms<200)',
    ]) {
      expect(runbook, piece).toContain(piece);
    }
  });
});

describe('helm_install (TASK-108t)', () => {
  /** The failure and timeout flags `helm_install` hands helm, one argument per line. */
  const flags = (env: string): string => {
    const args = bash(
      `helm() { printf '%s\\n' "$@"; }\nsource infra/k8s/bootstrap/lib/common.sh >/dev/null 2>&1\n` +
        `${env} helm_install rel chart 1.0 ns`,
    ).split('\n');
    const timeout = args.indexOf('--timeout');
    return [
      ...args.filter((arg) => arg === '--rollback-on-failure' || arg.startsWith('--wait')),
      `--timeout ${args[timeout + 1] ?? '?'}`,
    ].join(' ');
  };

  it.skipIf(!hasBash)(
    'keeps --rollback-on-failure and 10m for every caller that does not opt out',
    () => {
      expect(flags('')).toBe('--rollback-on-failure --timeout 10m');
    },
  );

  it.skipIf(!hasBash)('waits with the watcher and never rolls back when a caller opts out', () => {
    expect(flags('HELM_TIMEOUT=30m HELM_ROLLBACK_ON_FAILURE=0')).toBe(
      '--wait=watcher --timeout 30m',
    );
  });

  it('opts out for OpenSearch, and for nothing else', () => {
    const optOuts = [
      'infra/k8s/data/02-deploy.sh',
      'infra/k8s/data/01-install-operators.sh',
      'infra/k8s/bootstrap/04-install-addons.sh',
      'infra/observability/01-install.sh',
    ]
      .map((path) => [path, read(path).split('HELM_ROLLBACK_ON_FAILURE=0').length - 1] as const)
      .filter(([, count]) => count > 0);
    expect(optOuts).toEqual([['infra/k8s/data/02-deploy.sh', 1]]);
    expect(deploy).toContain('HELM_TIMEOUT=30m HELM_ROLLBACK_ON_FAILURE=0');
  });
});
