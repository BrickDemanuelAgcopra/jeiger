/**
 * `smoke.sh`'s rollout check when an autoscaler moves (TASK-126).
 *
 * v0.7.2's staging smoke (deploy run 39461871552, attempt 2) failed a healthy
 * release: KEDA scaled notification-worker 2 → 3 on start-up CPU in the middle
 * of the rollout, the third pod was still pulling its image, and the one-shot
 * check read "desired 3, updated 3, ready 2" and failed, so `deploy.sh` rolled
 * back. The check now waits (bounded) for every Deployment to settle, and after
 * the wait passes a Deployment whose every pod is on the release template and
 * whose ready and available pods reach its HPA's `minReplicas`.
 *
 * The functions are cut out of `smoke.sh` and run in bash, as
 * `smoke-rollout-images.test.ts` does, so the script itself is what is tested.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const repo = resolve(import.meta.dirname, '../../../..');
const smoke = readFileSync(join(repo, 'infra/release/smoke.sh'), 'utf8');

function helper(name: string): string {
  const found = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, 'mu').exec(smoke)?.[0];
  if (found === undefined) throw new Error(`smoke.sh has no ${name}()`);
  return found;
}

const hasTools = spawnSync('bash', ['-c', 'jq --version'], { encoding: 'utf8' }).status === 0;

/** `rollout_verdict desired ready updated available replicas hpaMin`. */
function verdict(...args: [number, number, number, number, number, number | '']): string {
  const script = [helper('rollout_verdict'), 'rollout_verdict "$@"'].join('\n');
  const run = spawnSync('bash', ['-s', '--', ...args.map(String)], {
    input: script,
    encoding: 'utf8',
  });
  return `${run.stdout}${run.stderr}`.trim();
}

/** `all_rolled_out <deployments json>`: true when it exits 0. */
function rolledOut(items: readonly object[]): boolean {
  const script = [helper('all_rolled_out'), 'all_rolled_out "$1"'].join('\n');
  const run = spawnSync('bash', ['-s', '--', JSON.stringify({ items })], {
    input: script,
    encoding: 'utf8',
  });
  return run.status === 0;
}

const deployment = (
  spec: number,
  ready: number,
  updated: number,
  available: number,
  pods: number,
) => ({
  spec: { replicas: spec },
  status: {
    readyReplicas: ready,
    updatedReplicas: updated,
    availableReplicas: available,
    replicas: pods,
  },
});

describe.skipIf(!hasTools)('rollout_verdict', () => {
  it('passes a finished rollout', () => {
    expect(verdict(3, 3, 3, 3, 3, '')).toBe('ok');
    expect(verdict(3, 3, 3, 3, 3, 2)).toBe('ok');
  });

  it("passes run 39461871552's notification-worker: KEDA scaled 2 → 3 and the third pod was still pulling", () => {
    expect(verdict(3, 2, 3, 2, 3, 2)).toBe('ok-hpa');
  });

  it('fails the same counts when no autoscaler owns the Deployment', () => {
    expect(verdict(3, 2, 3, 2, 3, '')).toBe(
      'fail is not fully rolled out (desired 3, updated 3, ready 2, available 2, pods 3)',
    );
  });

  it('fails while a pod of the old template is still running, autoscaler or not', () => {
    // updated < desired, or more pods than desired: somebody is still on the last release.
    expect(verdict(3, 3, 2, 3, 3, 2)).toMatch(/^fail is not fully rolled out/u);
    expect(verdict(3, 3, 3, 3, 4, 2)).toMatch(/^fail is not fully rolled out/u);
  });

  it("fails below the HPA's floor", () => {
    expect(verdict(3, 1, 3, 1, 3, 2)).toBe(
      'fail is not fully rolled out (desired 3, updated 3, ready 1, available 1, pods 3, HPA min 2)',
    );
    expect(verdict(3, 2, 3, 1, 3, 2)).toMatch(/^fail /u);
  });

  it('fails a Deployment scaled to zero', () => {
    expect(verdict(0, 0, 0, 0, 0, 2)).toBe('fail is scaled to zero replicas');
  });
});

describe.skipIf(!hasTools)('all_rolled_out (the bounded wait stops on it)', () => {
  it('is true only when every Deployment has settled', () => {
    expect(rolledOut([deployment(2, 2, 2, 2, 2), deployment(3, 3, 3, 3, 3)])).toBe(true);
    expect(rolledOut([deployment(2, 2, 2, 2, 2), deployment(3, 2, 3, 2, 3)])).toBe(false);
    expect(rolledOut([deployment(3, 3, 3, 3, 4)])).toBe(false);
    expect(rolledOut([])).toBe(false);
  });
});

describe('the wait is bounded and the floor comes from the HPA', () => {
  it('re-reads until settled or SMOKE_ROLLOUT_WAIT runs out, 120 s by default', () => {
    expect(smoke).toContain('rollout_deadline=$((SECONDS + ${SMOKE_ROLLOUT_WAIT:-120}))');
    expect(smoke).toMatch(
      /while \[\[ -n \$deployments \]\] && ! all_rolled_out "\$deployments" && \(\(SECONDS < rollout_deadline\)\); do/u,
    );
  });

  it('reads minReplicas by the Deployment each HPA scales', () => {
    expect(smoke).toContain('kubectl get hpa -n "$NAMESPACE" -o json');
    expect(smoke).toContain('.spec.scaleTargetRef.name');
  });
});
