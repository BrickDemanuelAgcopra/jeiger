/**
 * The GitHub Actions workflows, as a supply-chain surface (P35; CLAUDE.md,
 * GitHub Actions: "actions pinned by SHA", "least-permission `permissions:` per
 * job").
 *
 * `ci.yml`'s own header states three rules and the workflow follows all three.
 * Nothing enforced any of them, which is the same failure mode the coverage
 * exclude list had: a rule held by remembering, in a file that is edited by
 * every prompt that adds a gate.
 *
 * An action referenced by tag is a **mutable pointer running with a repository
 * token**. `actions/checkout@v5` is whatever the tag points at today, and a tag
 * can be moved; a 40-character commit SHA cannot. That is the whole argument, and
 * it is why this is a test rather than a convention.
 *
 * Lives in `apps/api/test/infra/` beside `dockerfiles.test.ts`, which asserts on
 * `infra/docker/` from the same place and for the same reason: the API is the
 * only workspace with a test runner that walks the repository, and a package of
 * its own for two files would be a package nobody runs.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const workflowDir = resolve(repoRoot, '.github/workflows');

const workflowNames = readdirSync(workflowDir)
  .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
  .toSorted();

const workflows = new Map(
  workflowNames.map((name) => [name, readFileSync(resolve(workflowDir, name), 'utf8')] as const),
);

/** Every `uses:` line, with the file and line number that carries it. */
interface Usage {
  readonly workflow: string;
  readonly line: number;
  readonly value: string;
}

const usages = (): Usage[] =>
  [...workflows].flatMap(([workflow, source]) =>
    source
      .split(/\r?\n/)
      .map((text, index) => ({ workflow, line: index + 1, text }))
      .filter((entry) => /^\s*(-\s+)?uses:\s/.test(entry.text))
      .map(({ workflow: file, line, text }) => ({
        workflow: file,
        line,
        value: text.replace(/^\s*(-\s+)?uses:\s*/, '').trim(),
      })),
  );

const label = (usage: Usage): string => `${usage.workflow}:${String(usage.line)} ${usage.value}`;

describe('the workflows', () => {
  it('exist, so a green sweep means something', () => {
    expect(workflowNames).toContain('ci.yml');
    expect(usages().length).toBeGreaterThanOrEqual(10);
  });

  it('pins every action to a 40-character commit SHA', () => {
    // A tag is a mutable pointer and these run with a repository token.
    const unpinned = usages()
      .filter((usage) => !/^[^@]+@[0-9a-f]{40}(\s|$)/.test(usage.value))
      .map((usage) => label(usage));

    expect(
      unpinned,
      'Pin to a commit SHA, not a tag. `gh api repos/<owner>/<repo>/tags` lists them.',
    ).toEqual([]);
  });

  it('names the version each SHA is, in a trailing comment', () => {
    // The comment is what Dependabot rewrites when it bumps the pin, and what
    // makes a forty-character hex string reviewable by a human.
    const uncommented = usages()
      .filter((usage) => !/#\s*v?\d+(\.\d+)*/.test(usage.value))
      .map((usage) => label(usage));

    expect(uncommented, 'Add a `# vN.N.N` comment naming the pinned release.').toEqual([]);
  });

  it('declares a deny-by-default permission block in every workflow', () => {
    // `permissions: {}` at the top, each job opening the one door it needs. The
    // GitHub default is read-all for the whole token, which is the opposite.
    const missing = [...workflows]
      .filter(([, source]) => !/^permissions:\s*\{\}\s*$/m.test(source))
      .map(([name]) => name);

    expect(missing, 'Add `permissions: {}` at the workflow level.').toEqual([]);
  });

  it('gives every job its own permissions and a timeout', () => {
    // A job with no `timeout-minutes` can hold a runner for six hours on a hung
    // step, and one with no `permissions` inherits whatever the workflow allows.
    const shortfalls: string[] = [];

    for (const [name, source] of workflows) {
      // Jobs are the keys two spaces deep under `jobs:`; steps and other keys are
      // deeper or elsewhere.
      const jobsAt = source.indexOf('\njobs:');
      expect(jobsAt, `${name} declares no jobs`).toBeGreaterThan(-1);

      const body = source.slice(jobsAt);
      const jobNames = [...body.matchAll(/^ {2}([a-z][\w-]*):$/gm)].map((match) => match[1] ?? '');
      expect(jobNames.length, `${name} declares no jobs`).toBeGreaterThan(0);

      for (const [index, job] of jobNames.entries()) {
        const start = body.indexOf(`\n  ${job}:`);
        const next = jobNames[index + 1];
        const end = next === undefined ? body.length : body.indexOf(`\n  ${next}:`);
        const block = body.slice(start, end);

        if (!/^\s{4}permissions:/m.test(block)) shortfalls.push(`${name}/${job}: no permissions`);
        if (!/^\s{4}timeout-minutes:/m.test(block)) shortfalls.push(`${name}/${job}: no timeout`);
      }
    }

    expect(shortfalls).toEqual([]);
  });

  it('runs the quality gates CLAUDE.md names', () => {
    const ci = workflows.get('ci.yml') ?? '';

    // Each of these is a gate somebody could delete while the workflow still
    // passes, and nothing else would notice.
    for (const step of [
      'run: pnpm lint',
      'run: pnpm typecheck',
      'run: pnpm test',
      'run: pnpm format:check',
      'run: pnpm build',
      // P35's floor, enforced where Docker is — since TASK-108f as six
      // `test:cov:blob` parts (two unit shards, four integration shards) and
      // one merge that applies the thresholds to the whole. A part alone runs
      // with the floor at 0 by design, so the merge step is the gate. The
      // advisory gate is a job of its own so an overnight advisory reads as one.
      // Since TASK-148 the parts are listed in `changes`, which picks them per
      // event.
      'run: pnpm --filter @jeiger/api test:cov:blob ${{ matrix.args }}',
      '{"part":"unit 2/2","args":"--project unit --shard=2/2","skip_boots":"1"}',
      '{"part":"unit app boots","args":"--project unit e2e.test.ts","stack":true}',
      '{"part":"integration 4/4","args":"--project integration --shard=4/4"}',
      'run: pnpm --filter @jeiger/api test:cov:merge',
      'run: pnpm audit --audit-level=high',
      // TASK-109a: every image is scanned, and fails on a fixable HIGH or
      // CRITICAL, by a Trivy binary held to its release checksum.
      '--scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1',
      'echo "${TRIVY_SHA256}  $RUNNER_TEMP/$archive" | sha256sum -c -',
    ]) {
      expect(ci, `ci.yml no longer runs \`${step}\``).toContain(step);
    }
  });

  it('makes the required `CI` check wait on every other job', () => {
    // `main`'s ruleset requires the one `CI` check (TASK-108h), which is the
    // `ci` job. A job missing from its `needs` is a job a pull request can
    // merge red through — the prod review of PR #16 named exactly that.
    const { jobs } = parse(workflows.get('ci.yml') ?? '') as {
      jobs: Record<string, { needs?: string | string[]; if?: string }>;
    };
    const gate = jobs['ci'];

    expect(gate, 'ci.yml has no `ci` job').toBeDefined();
    expect(gate?.if, 'the gate must run even when a job it needs failed').toBe('always()');
    expect([gate?.needs ?? []].flat().toSorted()).toEqual(
      Object.keys(jobs)
        .filter((job) => job !== 'ci')
        .toSorted(),
    );
  });

  it('lets `changes` skip exactly what TASK-108h, TASK-115 and TASK-148 name, and nothing else', () => {
    // TASK-108h: Playwright, by suite. TASK-115 (owner, 2026-10-17): A, a
    // tested merge, and B, the API matrix and its coverage on a docs-only
    // change. TASK-148 (owner, 2026-10-22): the coverage floor and the images
    // not on a push to `main`, and a tested merge keeps only WebKit, so
    // Playwright runs there with `quality` skipped. TASK-148b: `quality` split
    // into `quality`, `unit` and `build`, gated alike, and Playwright waits on
    // none of them. A job gated by anything else, or on another output, fails
    // here.
    const { jobs } = parse(workflows.get('ci.yml') ?? '') as {
      jobs: Record<string, { if?: string; steps?: { name?: string; if?: string; run?: string }[] }>;
    };
    const gates = Object.fromEntries(
      Object.entries(jobs)
        .filter(([, job]) => (job.if ?? '').includes('needs.changes'))
        .map(([name, job]) => [name, job.if]),
    );
    expect(gates).toEqual({
      integration: "needs.changes.outputs.api == 'true'",
      coverage: "always() && needs.changes.outputs.coverage == 'true'",
      // TASK-148: the apps Playwright serves, built once per run.
      'e2e-build': "!cancelled() && needs.changes.outputs.e2e == 'true'",
      e2e:
        "!cancelled() && needs.changes.outputs.e2e == 'true' && " +
        "needs.e2e-build.result == 'success'",
      'image-matrix': "needs.changes.outputs.images == 'true'",
      quality: "needs.changes.outputs.tested != 'true'",
      unit: "needs.changes.outputs.tested != 'true'",
      build: "needs.changes.outputs.tested != 'true'",
      audit: "needs.changes.outputs.tested != 'true'",
      helm: "needs.changes.outputs.tested != 'true'",
    });

    // B never drops the tests that read the documents: when the API matrix
    // skips, `quality` runs them, after Typecheck (they import the workspace,
    // and Typecheck builds every package the API imports, `^build`).
    const steps = jobs['quality']?.steps ?? [];
    const docs = steps.findIndex((step) => step.name === 'API document tests (docs-only change)');
    expect(steps[docs]?.if).toBe("needs.changes.outputs.api == 'false'");
    expect(steps[docs]?.run).toContain('test/quality');
    expect(steps[docs]?.run).toContain('test/infra');
    expect(docs).toBeGreaterThan(steps.findIndex((step) => step.name === 'Typecheck'));
  });

  it('runs every package but the API in the two unit parts, and nothing in neither (TASK-148b)', () => {
    // The split of `pnpm test --filter=!@jeiger/api`: a package in neither part
    // would never be tested, one in both would be tested twice.
    const { jobs } = parse(workflows.get('ci.yml') ?? '') as {
      jobs: Record<string, { strategy?: { matrix?: { include?: { filter: string }[] } } }>;
    };
    const filters = (jobs['unit']?.strategy?.matrix?.include ?? []).map((part) => part.filter);
    expect(filters).toEqual([
      '--filter=@jeiger/mobile --filter=@jeiger/ui-native',
      '--filter=!@jeiger/api --filter=!@jeiger/mobile --filter=!@jeiger/ui-native',
    ]);
  });

  it("reads and writes turbo's cache on a pull request only, and restores `.turbo` on hosted pull requests only (TASK-148b)", () => {
    // A push, the nightly run and a dispatched run (the one a tag cites) neither
    // read nor write it (prod operator, 2026-10-23), so they prove every package
    // cold. `local:` is turbo's "no cache".
    const { env, jobs } = parse(workflows.get('ci.yml') ?? '') as {
      env: Record<string, string>;
      jobs: Record<string, { steps?: { name?: string; if?: string }[] }>;
    };
    expect(env['TURBO_CACHE']).toBe(
      "${{ case(github.event_name == 'pull_request', 'local:rw,remote:rw', 'local:,remote:') }}",
    );
    // The kept directory is named by the workflow, on a jeiger-ci pull request
    // only — never by the runner image, which a workflow without this rule runs on.
    expect(env['TURBO_CACHE_DIR']).toBe(
      "${{ case(github.event_name == 'pull_request' && vars.CI_RUNNER != 'hosted', '/home/runner/actions-runner/_work/.turbo-cache', '.turbo/cache') }}",
    );
    const restores = Object.entries(jobs).flatMap(([job, body]) =>
      (body.steps ?? [])
        .filter((step) => step.name === 'Restore turbo cache')
        .map((step) => [job, step.if] as const),
    );
    expect(restores.length).toBeGreaterThan(0);
    for (const [job, gate] of restores) {
      expect(gate, job).toBe("vars.CI_RUNNER == 'hosted' && github.event_name == 'pull_request'");
    }
  });

  it('can choose every Playwright suite, each shard once', () => {
    // `changes` picks the suites a pull request needs from one list; an app
    // with a Playwright config missing from it would never run in CI, and a
    // missing shard would drop a slice of its files silently (owner, 2026-10-12).
    const { jobs } = parse(workflows.get('ci.yml') ?? '') as {
      jobs: Record<string, { steps?: { run?: string }[]; strategy?: { matrix?: unknown } }>;
    };
    const script = jobs['changes']?.steps?.[0]?.run ?? '';
    // TASK-148: one count per suite for hosted runners and one for jeiger-ci;
    // the shards themselves are generated from the counts, each 1..of
    // (ci-classify.test.ts runs that and holds the result).
    const counts = [...script.matchAll(/shards='(\{[^']*\})'/gu)].map(
      (match) => JSON.parse(match[1] ?? '{}') as Record<string, number>,
    );
    expect(counts, 'the hosted and the jeiger-ci shard counts in `changes`').toHaveLength(2);

    const apps = readdirSync(join(repoRoot, 'apps')).filter((app) =>
      existsSync(join(repoRoot, 'apps', app, 'playwright.config.ts')),
    );
    for (const count of counts) {
      expect(Object.keys(count).toSorted()).toEqual(apps.toSorted());
      for (const of of Object.values(count)) expect(Number.isInteger(of) && of >= 1).toBe(true);
    }
    expect(jobs['e2e']?.strategy?.matrix).toMatchObject({
      suite: '${{ fromJSON(needs.changes.outputs.suites) }}',
      // TASK-148: the engine is the event's, so WebKit is not a leg of a pull
      // request at all (ci-classify.test.ts holds which event gets which).
      project: '${{ fromJSON(needs.changes.outputs.projects) }}',
    });
    expect(jobs['e2e-build']?.strategy?.matrix).toMatchObject({
      app: '${{ fromJSON(needs.changes.outputs.builds) }}',
    });
    expect(jobs['integration']?.strategy?.matrix).toBe(
      '${{ fromJSON(needs.changes.outputs.api_matrix) }}',
    );
  });

  it('fails a Playwright job that skipped a test', () => {
    // The prod Claude approves while CI runs, so nobody reads the skip count
    // before a merge: the job itself must refuse a skip (owner, 2026-10-12).
    const { jobs } = parse(workflows.get('ci.yml') ?? '') as {
      jobs: Record<
        string,
        { steps?: { name?: string; run?: string; env?: Record<string, string> }[] }
      >;
    };
    const steps = jobs['e2e']?.steps ?? [];
    const journeys = steps.findIndex((step) => step.name === 'Journeys');
    const check = steps.findIndex((step) => step.name === 'No test skipped');

    expect(steps[journeys]?.run).toContain('--reporter=github,list,json');
    expect(steps[journeys]?.env?.['PLAYWRIGHT_JSON_OUTPUT_FILE']).toBeDefined();
    expect(check).toBe(journeys + 1);
    expect(steps[check]?.run).toMatch(/titles skipped[\s\S]*exit 1/u);
  });

  it('runs ci.yml on the jeiger-ci pool, with a variable back to hosted (TASK-148)', () => {
    // The release workflows hold a registry write token and the cluster's OIDC
    // trust; the CI box must never be where they run (ADR-046 §6).
    const runsOn = (name: string) =>
      Object.entries(
        (parse(workflows.get(name) ?? '') as { jobs: Record<string, { 'runs-on'?: unknown }> })
          .jobs,
      ).map(([job, body]) => [job, body['runs-on']] as const);
    for (const [job, value] of runsOn('ci.yml')) {
      expect(value, `ci.yml/${job}`).toBe(
        "${{ case(vars.CI_RUNNER == 'hosted', 'ubuntu-24.04', 'jeiger-ci') }}",
      );
    }
    for (const name of ['deploy.yml', 'operand-images.yml']) {
      for (const [job, value] of runsOn(name)) {
        expect(value, `${name}/${job}`).toBe('ubuntu-24.04');
      }
      expect(workflows.get(name)).not.toMatch(/jeiger-ci|self-hosted/u);
    }
  });

  it('runs the full set nightly and on demand, and never lets the nightly and a push cancel one another', () => {
    const { on, concurrency } = parse(workflows.get('ci.yml') ?? '') as {
      on: Record<string, unknown>;
      concurrency: { group: string };
    };
    expect(Object.keys(on).toSorted()).toEqual(
      ['pull_request', 'push', 'schedule', 'workflow_dispatch'].toSorted(),
    );
    // 01:30 UTC: clear of the CI box's 06:00 security reboot.
    expect(on['schedule']).toEqual([{ cron: '30 1 * * *' }]);
    expect(concurrency.group).toContain('github.event_name');
    // TASK-195: a dispatch is a release gate, keyed on its commit so a later
    // dispatch at another one cannot cancel it (runs 40262713810 / 40307997760).
    // Push, pull_request and schedule still key on the ref.
    expect(concurrency.group).toContain(
      "${{ github.event_name == 'workflow_dispatch' && github.sha || github.ref }}",
    );
  });

  it('never weakens the audit gate below high', () => {
    // `--audit-level=critical` would leave a reachable high advisory in the
    // build, which is the one thing CLAUDE.md is unambiguous about.
    const ci = workflows.get('ci.yml') ?? '';

    expect(ci).not.toMatch(/audit-level=(critical|moderate|low)/);
  });
});
