/**
 * TASK-115 · the `changes` job's classifier, run as CI runs it.
 *
 * The step's own script is read out of .github/workflows/ci.yml and run under
 * bash with `gh` replaced by a stub that answers from fixture files (and applies
 * `--jq` with the real jq, as `gh` does). So every rule is held on the text
 * that ships, not on a copy: TASK-148's event table (a pull request on
 * Chromium, a push on WebKit with the API unit parts only, the nightly and
 * dispatched runs whole), option A's tested merge (rule 1a: WebKit only, the
 * engine its pull request did not run), option B's docs-only API skip, and
 * option C's infra paths.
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
const BASE = 'b'.repeat(40);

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

/** Every Playwright shard, as `app n/of`. */
const shards = (o: Outputs): string[] =>
  (JSON.parse(o['suites'] ?? '[]') as { app: string; shard: number; of: number }[]).map(
    (s) => `${s.app} ${s.shard}/${s.of}`,
  );

/** The apps `e2e-build` builds (TASK-148). */
const builds = (o: Outputs): unknown => JSON.parse(o['builds'] ?? 'null');

/** The image groups `image-matrix` builds (TASK-148b). */
const imageGroups = (o: Outputs): unknown => JSON.parse(o['image_groups'] ?? 'null');
const EVERY_IMAGE = ['api', 'colyseus', 'web', 'business', 'admin'];

describe.skipIf(!tools)('ci.yml changes/classify, pull requests', () => {
  it('found the step', () => expect(classify).toContain('run_suites'));

  it('docs only: no Playwright, no API matrix, no coverage floor (option B)', () => {
    const r = pr(['docs/JEIGER_PRD.md', 'Pending_Tasks.md', 'docs/tasks/pending/TASK-169b.md']);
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

  it.each([
    ['apps/api/src/main.ts', ['api']],
    ['apps/game/src/index.ts', ['colyseus']],
    ['apps/admin/src/app/page.tsx', ['admin']],
    ['apps/web/src/app/page.tsx', ['web']],
    ['apps/business/src/app/page.tsx', ['business']],
  ])('%s: only the images it feeds (TASK-148b)', (path, groups) => {
    const r = pr([path]);
    expect(r.status, r.log).toBe(0);
    expect(imageGroups(r.outputs)).toEqual(groups);
    expect(r.outputs['images']).toBe('true');
  });

  it.each([
    ['pnpm-lock.yaml'],
    ['package.json'],
    ['apps/mobile/package.json'],
    ['packages/contracts/src/index.ts'],
    ['packages/config/src/env.ts'],
    // Any package fails towards building (prod operator, 2026-10-23), even
    // one no Dockerfile copies today.
    ['packages/ui/src/button.tsx'],
    ['packages/ui-native/src/button.tsx'],
    ['.nvmrc'],
    ['infra/docker/web.Dockerfile'],
    ['.dockerignore'],
    ['tsconfig.base.json'],
    ['.github/workflows/ci.yml'],
  ])('%s: every image, which all copy it (TASK-148b)', (path) => {
    const r = pr([path]);
    expect(imageGroups(r.outputs)).toEqual(EVERY_IMAGE);
    expect(r.outputs['images']).toBe('true');
  });

  it.each([
    ['docs/JEIGER_PRD.md'],
    ['apps/mobile/src/app/index.tsx'],
    ['infra/helm/jeiger/values.yaml'],
    ['infra/observability/alerts/queues.rules.yaml'],
  ])('%s: no image (TASK-148b)', (path) => {
    const r = pr([path]);
    expect(r.status, r.log).toBe(0);
    expect(imageGroups(r.outputs)).toEqual([]);
    expect(r.outputs['images']).toBe('false');
  });

  it('docs since a green commit (rule 2): skips, and vouches for no base (option A)', () => {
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
    expect(r.outputs).toMatchObject({
      e2e: 'false',
      api: 'false',
      coverage: 'false',
      proof: 'false',
    });
  });
});

describe.skipIf(!tools)('ci.yml changes/classify, by event (TASK-148)', () => {
  const event = (name: string, env: Record<string, string> = {}) =>
    run({ EVENT: name, ACTION: '', PR: '', HEAD: '', BEFORE: '', SHA: MERGE, ...env }, {});

  it('a push the API cannot place (rule 1b): WebKit on every suite, the API unit parts', () => {
    // No fixtures: every `gh` read fails, and a failure takes rule 1b.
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
      tested: 'false',
    });
  });

  /** A push of MERGE whose pull request's head is HEAD, with these parents and tested base. */
  const push = (parents: string[], testedBase: string | null) =>
    run(
      { EVENT: 'push', ACTION: '', PR: '', HEAD: '', BEFORE: BASE, SHA: MERGE },
      {
        [`repos/${REPO}/commits/${MERGE}/pulls`]: [
          { merge_commit_sha: MERGE, head: { sha: HEAD } },
        ],
        [`repos/${REPO}/commits/${MERGE}`]: { parents: parents.map((sha) => ({ sha })) },
        [`repos/${REPO}/commits/${HEAD}/statuses`]:
          testedBase === null
            ? []
            : [{ context: 'ci/tested-base', state: 'success', description: testedBase }],
      },
    );

  it('a tested merge (rule 1a, option A): WebKit only, nothing its pull request ran', () => {
    const r = push([BASE, HEAD], BASE);
    expect(r.status, r.log).toBe(0);
    expect(r.log).toContain('Only WebKit, which it did not run, runs now.');
    expect(suites(r.outputs)).toEqual(['web', 'business', 'admin']);
    expect(JSON.parse(r.outputs['projects'] ?? '')).toEqual(['webkit']);
    expect(r.outputs).toMatchObject({
      e2e: 'true',
      api: 'false',
      coverage: 'false',
      images: 'false',
      tested: 'true',
    });
  });

  it.each([
    ['a squash merge (one parent)', [HEAD], BASE],
    ['a merge on a newer main than the run saw', [OTHER, HEAD], BASE],
    ['a pull request head with no tested-base status', [BASE, HEAD], null],
  ])('%s: rule 1b, the API unit parts run again', (_name, parents, testedBase) => {
    const r = push(parents, testedBase);
    expect(r.status, r.log).toBe(0);
    expect(parts(r.outputs)).toEqual(UNIT);
    expect(r.outputs).toMatchObject({ e2e: 'true', api: 'true', tested: 'false' });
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
      // TASK-148b: never narrowed by paths.
      expect(JSON.parse(r.outputs['image_groups'] ?? 'null')).toEqual([
        'api',
        'colyseus',
        'web',
        'business',
        'admin',
      ]);
    },
  );

  it('every suite shard appears once per engine on the full run', () => {
    // jeiger-ci (the default): seven runners on two boxes (owner, 2026-11-27).
    expect(shards(event('schedule').outputs)).toEqual([
      'web 1/4',
      'web 2/4',
      'web 3/4',
      'web 4/4',
      'business 1/3',
      'business 2/3',
      'business 3/3',
      'admin 1/3',
      'admin 2/3',
      'admin 3/3',
    ]);
    // CI_RUNNER=hosted (free on the public repo, owner 2026-12-01): web 4 too,
    // or a web shard's sign-ups pass the auth bucket (429s, run 46892980447).
    expect(shards(event('schedule', { RUNNER: 'hosted' }).outputs)).toEqual([
      'web 1/4',
      'web 2/4',
      'web 3/4',
      'web 4/4',
      'business 1/3',
      'business 2/3',
      'business 3/3',
      'admin 1/4',
      'admin 2/4',
      'admin 3/4',
      'admin 4/4',
    ]);
  });

  it('builds each app the suites serve once, apps/web for business too (TASK-148)', () => {
    expect(builds(event('schedule').outputs)).toEqual(['admin', 'business', 'web']);
    expect(builds(pr(['apps/admin/src/app/page.tsx']).outputs)).toEqual(['admin']);
    expect(builds(pr(['apps/business/src/app/page.tsx']).outputs)).toEqual(['business', 'web']);
    expect(builds(pr(['docs/JEIGER_PRD.md']).outputs)).toEqual([]);
  });

  it('asks the API nothing on a nightly or dispatched run', () => {
    // The fixtures are empty: a `gh` call would print the stub's complaint.
    expect(event('schedule').log).not.toContain('gh stub: no fixture');
    expect(event('workflow_dispatch').log).not.toContain('gh stub: no fixture');
  });
});

describe('ci.yml: the `CI` gate writes one status and nothing else (option A)', () => {
  it('reads the merge commit and writes `ci/tested-base`: contents read, statuses write', () => {
    const ci = (workflow.jobs['ci'] as unknown as { permissions?: Record<string, string> })
      .permissions;
    expect(ci).toEqual({ contents: 'read', statuses: 'write' });
  });
});

describe.skipIf(!tools)(
  'ci.yml `CI` gate: a job the event did not schedule vs a job that failed',
  () => {
    const gate =
      workflow.jobs['ci']?.steps.find((step) => step.name === 'Verify every job succeeded')?.run ??
      '';
    const JOBS = [
      'changes',
      'quality',
      'unit',
      'build',
      'integration',
      'coverage',
      'e2e-build',
      'e2e',
      'helm',
      'audit',
    ];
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
    const tested = {
      e2e: 'true',
      api: 'false',
      coverage: 'false',
      images: 'false',
      tested: 'true',
    };
    const PROVED = [
      'quality',
      'unit',
      'build',
      'integration',
      'coverage',
      'helm',
      'audit',
      ...IMAGES,
    ];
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

    // TASK-148b (prod operator, 2026-10-23): the jobs `quality` split into, and
    // the Playwright build that no longer waits for them, are skipped only when
    // `changes` says so — otherwise the gate is red.
    it.each(['quality', 'unit', 'build', 'e2e-build'])(
      '%s skipped on a pull request `changes` did not skip it on: red',
      (job) => {
        const r = verdict(pull, { [job]: 'skipped' });
        expect(r.status).toBe(1);
        expect(r.log).toContain(`did not succeed: ${job}`);
      },
    );

    it('unit or build failed: red', () => {
      for (const job of ['unit', 'build']) {
        const r = verdict(pull, { [job]: 'failure' });
        expect(r.status, job).toBe(1);
        expect(r.log).toContain(`did not succeed: ${job}`);
      }
    });

    it('images narrowed to none by `changes` (images=false): their skips are green', () => {
      const r = verdict(
        { ...pull, images: 'false' },
        { 'image-matrix': 'skipped', images: 'skipped' },
      );
      expect(r.status, r.log).toBe(0);
    });

    it('a tested merge: everything its pull request proved skipped, WebKit green: green', () => {
      const r = verdict(tested, Object.fromEntries(PROVED.map((job) => [job, 'skipped'])));
      expect(r.status, r.log).toBe(0);
    });

    it('a tested merge whose WebKit skipped: red', () => {
      const r = verdict(tested, {
        ...Object.fromEntries(PROVED.map((job) => [job, 'skipped'])),
        e2e: 'skipped',
      });
      expect(r.status).toBe(1);
      expect(r.log).toContain('did not succeed: e2e');
    });
  },
);
