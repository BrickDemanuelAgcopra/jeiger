/**
 * TASK-117e · smoke's rollout check knows a deployable from somebody else's image.
 *
 * v0.7.0-rc.1 (deploy run 39192437766) rolled back on staging: the chart now
 * ships `media-origin`, an nginx pinned by digest that carries the jeiger labels
 * but is no deployable, and the rollout loop asked `image_tag` for its tag —
 * "infra/docker/images.json has no entry for 'media-origin'".
 *
 * `image_problem` is the real helper, pulled out of smoke.sh and run by bash
 * over the real lib.sh, as `smoke-admin-totp.test.ts` runs its helpers:
 *
 *  - a deployable still has to run this release's tag in every container;
 *  - a non-deployable passes only when pinned by digest — the chart's own
 *    `mediaOrigin.image` does, a floating tag does not.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const repo = resolve(import.meta.dirname, '../../../..');
const smoke = readFileSync(join(repo, 'infra/release/smoke.sh'), 'utf8');
const values = parse(readFileSync(join(repo, 'infra/helm/jeiger/values.yaml'), 'utf8')) as {
  mediaOrigin: { image: string };
};

function helper(name: string): string {
  const found = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, 'mu').exec(smoke)?.[0];
  if (found === undefined) throw new Error(`smoke.sh has no ${name}()`);
  return found;
}

const hasTools = spawnSync('bash', ['-c', 'jq --version'], { encoding: 'utf8' }).status === 0;

/** What image_problem prints for one Deployment at v0.7.0-rc.2 on staging. */
function problem(name: string, images: string): { code: number | null; out: string } {
  const script = [
    `source ${JSON.stringify(join(repo, 'infra/release/lib.sh').replaceAll('\\', '/'))}`,
    'TAG=v0.7.0-rc.2 ENVIRONMENT=staging',
    helper('image_problem'),
    'image_problem "$1" "$2"',
  ].join('\n');
  const run = spawnSync('bash', ['-s', '--', name, images], { input: script, encoding: 'utf8' });
  return { code: run.status, out: `${run.stdout}${run.stderr}`.trim() };
}

const ghcr = (name: string, tag: string) => `ghcr.io/brickdemanuelagcopra/${name}:${tag}`;

describe.skipIf(!hasTools)('image_problem', () => {
  it('passes a deployable at this release, with the -<env> suffix where images.json says so', () => {
    expect(problem('api-core', ghcr('api-core', 'v0.7.0-rc.2'))).toEqual({ code: 0, out: '' });
    expect(problem('web-admin', ghcr('web-admin', 'v0.7.0-rc.2-staging'))).toEqual({
      code: 0,
      out: '',
    });
  });

  it('fails a deployable on any other tag, in any container', () => {
    expect(problem('api-core', ghcr('api-core', 'v0.6.2')).out).toContain(
      'expected the tag v0.7.0-rc.2',
    );
    expect(problem('web-admin', ghcr('web-admin', 'v0.7.0-rc.2')).out).toContain(
      'expected the tag v0.7.0-rc.2-staging',
    );
    // A sidecar pinned by digest does not exempt a deployable's pod.
    expect(
      problem('api-core', `${ghcr('api-core', 'v0.7.0-rc.2')},${values.mediaOrigin.image}`).out,
    ).toContain('expected the tag');
  });

  it("passes media-origin at the chart's own digest-pinned image", () => {
    expect(values.mediaOrigin.image).toMatch(/@sha256:[0-9a-f]{64}$/u);
    expect(problem('media-origin', values.mediaOrigin.image)).toEqual({ code: 0, out: '' });
  });

  it('fails a non-deployable on a floating tag, rather than dying', () => {
    const floating = values.mediaOrigin.image.replace(/@sha256:.*$/u, '');
    const result = problem('media-origin', floating);
    expect(result.code).toBe(0);
    expect(result.out).toContain('must be pinned by digest');
    expect(result.out).not.toContain('has no entry');
  });
});
