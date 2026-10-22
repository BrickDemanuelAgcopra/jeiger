/**
 * TASK-115 · the `changes` job's classifier, run as CI runs it.
 *
 * The step's own script is read out of .github/workflows/ci.yml and run under
 * bash with `gh` replaced by a stub that answers from fixture files (and applies
 * `--jq` with the real jq, as `gh` does). So every rule is held on the text
 * that ships, not on a copy: TASK-148's event table (a pull request on
 * Chromium, a push on WebKit with the API unit parts only, the nightly and
 * dispatched runs whole), option B's docs-only API skip, and option C's infra
 * paths. TASK-148 replaced option A's tested-merge skip, which ran nothing on a
 * push to `main`.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const repo = resolve(import.meta.dirname, '../../../..');
const workflow = parse(readFileSync(join(repo, '.github/workflows/ci.yml'), 'utf8')) as {
  jobs: Record<string, { steps: { id?: string; name?: string; run?: string }[] }>;
};
const classify = workflow.jobs['changes']?.steps.find((step) => step.id === 'classify')?.run ?? '';
const tools = ['bash', 'jq'].every((tool) => spawnSync(tool, ['--version']).status === 0);

const REPO = 'acme/jeiger';
const HEAD = 'h'.repeat(40);
const MERGE = 'm'.repeat(40);
const OTHER = 'o'.repeat(40);

/** `gh api [--paginate] PATH [--jq FILTER]`, answered from $GH_FIXTURES. */
const STUB = `#!/usr/bin/env bash
shift
path=''; filter=''
while (($#)); do
  case "$1" in
    --paginate) shift ;;
    --jq) filter="$2"; shift 2 ;;
    *) path="$1"; shift ;;
  esac
done
file="$GH_FIXTURES/$(printf '%s' "$path" | tr '/?=&.' '_____')"
[[ -f $file ]] || { echo "gh stub: no fixture for $path" >&2; exit 1; }
if [[ -n $filter ]]; then jq -r "$filter" "$file"; else cat "$file"; fi
`;

/** Git Bash on Windows reads forward slashes; elsewhere this changes nothing. */
const slash = (p: string) => p.replaceAll('\\', '/');

type Fixtures = Record<string, unknown>;
type Outputs = Record<string, string>;

function run(
  env: Record<string, string>,
  fixtures: Fixtures,
): { status: number | null; outputs: Outputs; log: string } {
  const work = mkdtempSync(join(tmpdir(), 'classify-'));
  const dir = join(work, 'fixtures');
  mkdirSync(dir);
  for (const [path, body] of Object.entries(fixtures)) {
    writeFileSync(join(dir, path.replaceAll(/[/?=&.]/g, '_')), JSON.stringify(body));
  }
  writeFileSync(join(work, 'gh'), STUB);
  const output = join(work, 'output');
  writeFileSync(output, '');
  const result = spawnSync('bash', [], {
    input: `set -eo pipefail\ngh() { bash '${slash(join(work, 'gh'))}' "$@"; }\n${classify}`,
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'] ?? '',
      GH_FIXTURES: slash(dir),
      GITHUB_OUTPUT: slash(output),
      REPO,
      ...env,
    },
  });
  const outputs: Outputs = {};
  for (const line of readFileSync(output, 'utf8').split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) outputs[line.slice(0, at)] = line.slice(at + 1);
  }
  return { status: result.status, outputs, log: `${result.stdout}${result.stderr}` };
}

/** A pull request touching `paths`. */
function pr(paths: string[]) {
  return run(
    { EVENT: 'pull_request', ACTION: 'opened', PR: '7', HEAD, BEFORE: '', SHA: MERGE },
    { [`repos/${REPO}/pulls/7/files`]: paths.map((filename) => ({ filename })) },
  );
}

/** The API matrix's parts, by name. */
const parts = (o: Outputs): string[] =>
  (JSON.parse(o['api_matrix'] ?? '{"include":[]}') as { include: { part: string }[] }).include.map(
    (p) => p.part,
  );
const UNIT = ['unit 1/2', 'unit 2/2', 'unit app boots'];
const INTEGRATION = ['integration 1/4', 'integration 2/4', 'integration 3/4', 'integration 4/4'];

const suites = (o: Outputs): string[] =>
  (JSON.parse(o['suites'] ?? '[]') as { app: string }[])
    .map((s) => s.app)
    .filter((a, i, all) => all.indexOf(a) === i);

describe.skipIf(!tools)('ci.yml changes/classify, pull requests', () => {
  it('found the step', () => expect(classify).toContain('run_suites'));

  it('docs only: no Playwright, no API matrix, no coverage floor (option B)', () => {
    const r = pr(['docs/JEIGER_PRD.md', 'Pending_Tasks.md']);
    expect(r.status, r.log).toBe(0);
    expect(r.outputs).toMatchObject({ e2e: 'false', api: 'false', coverage: 'false' });
  });

  it('Chromium only, every API part with the floor, and the images (TASK-148)', () => {
    const r = pr(['apps/api/src/main.ts']);
    expect(r.status, r.log).toBe(0);
    expect(JSON.parse(r.outputs['projects'] ?? '')).toEqual(['chromium']);
    expect(parts(r.outputs)).toEqual([...UNIT, ...INTEGRATION]);
    expect(r.outputs).toMatchObject({ api: 'true', coverage: 'true', images: 'true' });
  });

  it('an infra/**/ALERTS.md-only change still runs the tests that read it (quality runs test/infra)', () => {
    const r = pr(['infra/observability/docs/ALERTS.md']);
    expect(r.outputs).toMatchObject({ e2e: 'false', api: 'false' });
    const step = workflow.jobs['quality']?.steps.find(
      (s) => s.name === 'API document tests (docs-only change)',
    );
    expect(step?.run).toContain('test/quality');
    expect(step?.run).toContain('test/infra');
  });

  it.each([
    ['infra/observability/alerts/queues.rules.yaml'],
    ['infra/k8s/data/base/cassandra/maintenance.yaml'],
    ['apps/api/test/infra/worker-database.test.ts'],
    ['infra/helm/jeiger/values.yaml'],
  ])('%s: every API suite, no Playwright (option C)', (path) => {
    const r = pr([path]);
    expect(r.outputs).toMatchObject({ e2e: 'false', api: 'true' });
  });

  it.each([
    ['infra/local/.env'],
    ['apps/api/src/main.ts'],
    ['packages/contracts/src/index.ts'],
    ['.github/workflows/ci.yml'],
  ])('%s: shared code, every Playwright suite', (path) => {
    const r = pr([path]);
    expect(r.outputs).toMatchObject({ e2e: 'true', api: 'true' });
    expect(suites(r.outputs)).toEqual(['web', 'business', 'admin']);
  });

  it('one app: that app only (business with web)', () => {
    expect(suites(pr(['apps/admin/src/app/page.tsx']).outputs)).toEqual(['admin']);
    expect(suites(pr(['apps/web/src/app/page.tsx']).outputs)).toEqual(['web', 'business']);
  });

  it('docs since a green commit (rule 2): skips', () => {
    const r = run(
      { EVENT: 'pull_request', ACTION: 'synchronize', PR: '7', HEAD, BEFORE: OTHER, SHA: MERGE },
      {
        [`repos/${REPO}/compare/${OTHER}...${HEAD}`]: {
          status: 'ahead',
          files: [{ filename: 'docs/x.md' }],
        },
        [`repos/${REPO}/commits/${OTHER}/check-runs?check_name=CI`]: {
          check_runs: [{ app: { slug: 'github-actions' }, conclusion: 'success' }],
        },
      },
    );
    expect(r.outputs).toMatchObject({ e2e: 'false', api: 'false', coverage: 'false' });
  });
});

describe.skipIf(!tools)('ci.yml changes/classify, by event (TASK-148)', () => {
  const event = (name: string) =>
    run({ EVENT: name, ACTION: '', PR: '', HEAD: '', BEFORE: '', SHA: MERGE }, {});

  it('a push to main: WebKit on every suite, the API unit parts, no floor, no images', () => {
    const r = event('push');
    expect(r.status, r.log).toBe(0);
    expect(suites(r.outputs)).toEqual(['web', 'business', 'admin']);
    expect(JSON.parse(r.outputs['projects'] ?? '')).toEqual(['webkit']);
    expect(parts(r.outputs)).toEqual(UNIT);
    expect(r.outputs).toMatchObject({
      e2e: 'true',
      api: 'true',
      coverage: 'false',
      images: 'false',
    });
  });

  it.each(['schedule', 'workflow_dispatch'])(
    '%s: the full run, both engines, every part',
    (name) => {
      const r = event(name);
      expect(r.status, r.log).toBe(0);
      expect(suites(r.outputs)).toEqual(['web', 'business', 'admin']);
      expect(JSON.parse(r.outputs['projects'] ?? '')).toEqual(['chromium', 'webkit']);
      expect(parts(r.outputs)).toEqual([...UNIT, ...INTEGRATION]);
      expect(r.outputs).toMatchObject({
        e2e: 'true',
        api: 'true',
        coverage: 'true',
        images: 'true',
      });
    },
  );

  it('every suite shard appears once per engine on the full run', () => {
    const r = event('schedule');
    expect(JSON.parse(r.outputs['suites'] ?? '[]')).toHaveLength(9);
  });

  it('asks the API nothing outside a pull request', () => {
    // The fixtures are empty: a `gh` call would fail the step.
    expect(event('push').log).not.toContain('gh stub: no fixture');
  });
});

describe('ci.yml: the `CI` gate needs no token', () => {
  it('reads only `needs`, so it holds no permission (TASK-148 removed the tested-base status)', () => {
    const ci = (workflow.jobs['ci'] as unknown as { permissions?: Record<string, string> })
      .permissions;
    expect(ci).toEqual({});
  });
});

describe.skipIf(!tools)(
  'ci.yml `CI` gate: a job the event did not schedule vs a job that failed',
  () => {
    const gate =
      workflow.jobs['ci']?.steps.find((step) => step.name === 'Verify every job succeeded')?.run ??
      '';
    const JOBS = ['changes', 'quality', 'integration', 'coverage', 'e2e', 'helm', 'audit'];
    const IMAGES = ['image-matrix', 'images'];

    function verdict(outputs: Outputs, results: Record<string, string>) {
      const needs = Object.fromEntries(
        [...JOBS, ...IMAGES].map((job) => [
          job,
          { result: results[job] ?? 'success', outputs: job === 'changes' ? outputs : {} },
        ]),
      );
      const result = spawnSync('bash', [], {
        input: `set -eo pipefail\n${gate}`,
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '', NEEDS: JSON.stringify(needs) },
      });
      return { status: result.status, log: `${result.stdout}${result.stderr}` };
    }
    const push = { e2e: 'true', api: 'true', coverage: 'false', images: 'false' };
    const pull = { e2e: 'true', api: 'true', coverage: 'true', images: 'true' };

    it('found the step', () => expect(gate).toContain('$coverage'));

    it('a pull request whose matrix had no WebKit leg: green', () => {
      expect(verdict(pull, {}).status).toBe(0);
    });

    it('a push: coverage and the images not scheduled, so their skips are green', () => {
      const r = verdict(push, {
        coverage: 'skipped',
        'image-matrix': 'skipped',
        images: 'skipped',
      });
      expect(r.status, r.log).toBe(0);
    });

    it('a skip the event did not schedule is red (images skipped on a pull request)', () => {
      const r = verdict(pull, { 'image-matrix': 'skipped', images: 'skipped' });
      expect(r.status).toBe(1);
      expect(r.log).toMatch(/did not succeed: image-matrix\s+images/u);
    });

    it('a leg that skipped a test failed its job (`No test skipped`), and the gate is red', () => {
      const r = verdict(push, {
        coverage: 'skipped',
        'image-matrix': 'skipped',
        images: 'skipped',
        e2e: 'failure',
      });
      expect(r.status).toBe(1);
      expect(r.log).toContain('did not succeed: e2e');
    });

    it('Playwright skipped while `changes` scheduled it: red', () => {
      expect(verdict(pull, { e2e: 'skipped' }).status).toBe(1);
    });
  },
);
