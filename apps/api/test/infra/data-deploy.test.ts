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
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
