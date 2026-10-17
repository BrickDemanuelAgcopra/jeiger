/**
 * TASK-115 · the `changes` job's classifier, run as CI runs it.
 *
 * The step's own script is read out of .github/workflows/ci.yml and run under
 * bash with `gh` replaced by a stub that answers from fixture files (and applies
 * `--jq` with the real jq, as `gh` does). So every rule is held on the text
 * that ships, not on a copy: option A's tested-merge skip and its invariant
 * (prod operator, #75 review: the PR is the one whose merge_commit_sha is this
 * commit, and the parents are exactly [tested base, PR head]), option B's
 * docs-only API skip, and option C's infra paths.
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
const BASE = 'b'.repeat(40);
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

const suites = (o: Outputs): string[] =>
  (JSON.parse(o['suites'] ?? '[]') as { app: string }[])
    .map((s) => s.app)
    .filter((a, i, all) => all.indexOf(a) === i);

describe.skipIf(!tools)('ci.yml changes/classify, pull requests', () => {
  it('found the step', () => expect(classify).toContain('run_suites'));

  it('docs only: no Playwright, no API matrix (option B)', () => {
    const r = pr(['docs/JEIGER_PRD.md', 'Pending_Tasks.md']);
    expect(r.status, r.log).toBe(0);
    expect(r.outputs).toMatchObject({ e2e: 'false', api: 'false', tested: 'false' });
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

  it('docs since a green commit (rule 2): skips, and does not vouch for its base', () => {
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
    expect(r.outputs).toMatchObject({ e2e: 'false', api: 'false', proof: 'false' });
  });
});

describe('ci.yml: the job that records the tested base can read what it needs', () => {
  it('`CI` holds contents: read (the merge commit) and statuses: write (the status)', () => {
    // #75's own run: statuses: write alone, and the merge-commit read was 403.
    const ci = (workflow.jobs['ci'] as unknown as { permissions?: Record<string, string> })
      .permissions;
    expect(ci).toEqual({ contents: 'read', statuses: 'write' });
  });
});

describe.skipIf(!tools)('ci.yml changes/classify, a push to main (option A, rule 0)', () => {
  function push(fixtures: { pulls: unknown; parents: string[]; statuses?: unknown }) {
    return run(
      { EVENT: 'push', ACTION: '', PR: '', HEAD: '', BEFORE: '', SHA: MERGE },
      {
        [`repos/${REPO}/commits/${MERGE}/pulls`]: fixtures.pulls,
        [`repos/${REPO}/commits/${MERGE}`]: { parents: fixtures.parents.map((sha) => ({ sha })) },
        [`repos/${REPO}/commits/${HEAD}/statuses`]: fixtures.statuses ?? [],
      },
    );
  }
  const tested = [{ context: 'ci/tested-base', state: 'success', description: BASE }];
  const thisPr = [{ merge_commit_sha: MERGE, head: { sha: HEAD } }];

  it('a merge [tested base, PR head] of the PR whose merge commit this is: nothing runs', () => {
    const r = push({ pulls: thisPr, parents: [BASE, HEAD], statuses: tested });
    expect(r.status, r.log).toBe(0);
    expect(r.outputs).toMatchObject({ tested: 'true', api: 'false', e2e: 'false' });
    expect(r.log).toContain('was green on exactly');
  });

  it('a squash merge (one parent): everything', () => {
    const r = push({ pulls: thisPr, parents: [BASE], statuses: tested });
    expect(r.outputs).toMatchObject({ tested: 'false', api: 'true', e2e: 'true' });
  });

  it('main moved after the PR run (first parent is not the tested base): everything', () => {
    const r = push({ pulls: thisPr, parents: [OTHER, HEAD], statuses: tested });
    expect(r.outputs).toMatchObject({ tested: 'false', e2e: 'true' });
  });

  it("the PR listed first is not this commit's (merge_commit_sha differs): everything", () => {
    const r = push({
      pulls: [{ merge_commit_sha: OTHER, head: { sha: HEAD } }],
      parents: [BASE, HEAD],
      statuses: tested,
    });
    expect(r.outputs).toMatchObject({ tested: 'false', e2e: 'true' });
  });

  it('no status, or a failed one: everything', () => {
    expect(push({ pulls: thisPr, parents: [BASE, HEAD] }).outputs['tested']).toBe('false');
    const failed = [{ context: 'ci/tested-base', state: 'failure', description: BASE }];
    expect(push({ pulls: thisPr, parents: [BASE, HEAD], statuses: failed }).outputs['tested']).toBe(
      'false',
    );
  });

  it('the API not answering: everything', () => {
    const r = run({ EVENT: 'push', ACTION: '', PR: '', HEAD: '', BEFORE: '', SHA: MERGE }, {});
    expect(r.status, r.log).toBe(0);
    expect(r.outputs).toMatchObject({ tested: 'false', e2e: 'true', api: 'true' });
  });
});
