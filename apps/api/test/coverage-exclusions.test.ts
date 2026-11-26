/**
 * The coverage floor measures the whole service (P35; CLAUDE.md, Testing &
 * quality gates: "coverage floor 80% on `apps/api`").
 *
 * A coverage threshold is only as honest as its `exclude` list, and an exclude
 * list maintained by remembering rots silently: every prompt from P20 onward
 * filled a module folder that was listed as an empty stub, and not one of them
 * removed the line. By P35 **seven implemented modules** — `ai`, `analytics`,
 * `commerce`, `event`, `feed`, `monetization` and `search`, twenty-one thousand
 * lines — were outside the measurement, so the gate was reporting 80% of a
 * shrinking fraction of the service and nothing said so.
 *
 * This file makes the rule mechanical:
 *
 * 1. **A `src/modules/*` folder may be excluded only while it contains no
 *    TypeScript.** The prompt that fills one does not have to remember anything;
 *    it writes a file and this test tells it to delete a line.
 * 2. **Every other exclusion is named here with its reason**, so the list cannot
 *    grow a line nobody argued for. Composition roots, the pre-load telemetry
 *    bootstrap, the CLI entrypoints and the SQL migrations are the four
 *    categories, and each is exercised somewhere that is not a unit test.
 * 3. **Every excluded path still exists.** An exclusion for a file that has been
 *    renamed covers nothing and would keep covering nothing.
 *
 * It **imports** `vitest.config.ts` rather than parsing it, so what it asserts on
 * is the object the run is configured from — a list read out of the file with a
 * regex would match apostrophes inside the comments, which is exactly what the
 * first version of this test did.
 */

import { readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import vitestConfig from '../vitest.config.js';

/** The coverage block of the imported config, narrowed to what is asserted on. */
interface CoverageBlock {
  readonly exclude?: readonly string[];
  readonly thresholds?: Readonly<Record<string, unknown>>;
}

const coverage = (): CoverageBlock => {
  const block = (vitestConfig as { test?: { coverage?: CoverageBlock } }).test?.coverage;
  expect(block, 'vitest.config.ts declares no coverage block').toBeDefined();
  return block ?? {};
};

const excludedPaths = (): readonly string[] => {
  const list = coverage().exclude;
  expect(list, 'the coverage block declares no `exclude` list').toBeDefined();
  // A guard against a refactor that empties it: every assertion below would pass
  // against nothing.
  expect((list ?? []).length).toBeGreaterThan(5);
  return list ?? [];
};

/** Every `src/modules/<name>` folder on disk. */
const moduleFolders = (): string[] =>
  readdirSync('src/modules', { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();

/** Does this folder contain any TypeScript, at any depth? */
const hasTypeScript = (dir: string): boolean => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (hasTypeScript(path)) return true;
    } else if (entry.name.endsWith('.ts')) {
      return true;
    }
  }
  return false;
};

/**
 * The four categories of non-module exclusion, each with the reason it is not
 * unit-testable and where it *is* exercised.
 *
 * Listed here rather than only in the config so that adding a fifth means
 * arguing for it in a test somebody reviews.
 */
/**
 * A **module-folder** exclusion is exactly `src/modules/<name>/**` — the shape
 * the emptiness rule is about.
 *
 * Anything else under `src/modules/` is a *file* exclusion inside a module that
 * is otherwise measured, and those are governed by the other rule below: they
 * must be argued in `ALLOWED_NON_MODULE_EXCLUSIONS`. Before P57 this test read
 * every `src/modules/` path as a folder, so the first such exclusion made it
 * call `readdirSync` on a `.ts` file — which is the right instinct (excluding
 * *inside* a module is how a floor erodes) expressed in the wrong place.
 */
const MODULE_FOLDER = /^src\/modules\/([^/]+)\/\*\*$/;

const moduleFolderExclusions = (): string[] =>
  excludedPaths().flatMap((path) => {
    const match = MODULE_FOLDER.exec(path);
    return match?.[1] === undefined ? [] : [match[1]];
  });

const ALLOWED_NON_MODULE_EXCLUSIONS: ReadonlyMap<string, string> = new Map([
  ['src/main.ts', 'composition root; exercised by bootstrap.e2e.test.ts and by `pnpm dev`'],
  ['src/worker.ts', 'one `await` at module scope; `worker-entrypoint.ts` is covered'],
  ['src/notification.ts', 'one `await` at module scope'],
  ['src/indexer.ts', 'one `await` at module scope'],
  ['src/telemetry/otel.ts', 'pre-load bootstrap; runs before the app exists'],
  ['src/notification-worker.module.ts', 'framework assembly; composition-roots.test.ts asserts it'],
  ['src/api-worker.module.ts', 'framework assembly; composition-roots.test.ts asserts it'],
  ['src/**/*.module.ts', 'framework assembly'],
  ['src/infra/database/scripts/**', 'CLI entrypoints; proved by `pnpm db:migrate`'],
  ['src/infra/database/data-source.cli.ts', 'CLI entrypoint for typeorm migration:generate'],
  [
    'src/infra/cassandra/scripts/migrate-cql.ts',
    'CLI entrypoint; its one decision is `cql-migration-target.guard.ts`, which is covered',
  ],
  [
    'src/modules/notification/scripts/provider-probe.ts',
    'CLI entrypoint; boots the whole app and sends real messages — P41a added it after this ' +
      'list was written, and P57 found it sitting at 0 of 32 branches inside the floor',
  ],
  ['src/migrations/**', 'SQL; applied and reverted against real PostgreSQL in test/integration'],
]);

describe('the coverage exclude list', () => {
  it('excludes a module folder only while it is empty', () => {
    const excludedModules = moduleFolderExclusions();

    const implemented = excludedModules.filter(
      (name) => existsSync(join('src/modules', name)) && hasTypeScript(join('src/modules', name)),
    );

    expect(
      implemented,
      'These modules have source and are excluded from the coverage floor. Delete their lines ' +
        'from vitest.config.ts — the gate is not measuring them.',
    ).toEqual([]);
  });

  it('excludes a module folder that actually exists', () => {
    const excludedModules = moduleFolderExclusions();

    const missing = excludedModules.filter((name) => !existsSync(join('src/modules', name)));

    expect(missing, 'an exclusion for a folder that is not there covers nothing').toEqual([]);
  });

  it('measures every module that has been implemented', () => {
    // The other direction, and the one that matters: a module with source in it
    // is inside the floor. Stated positively so a reader can see the list.
    const excluded = new Set(moduleFolderExclusions());

    const measured = moduleFolders().filter(
      (name) => hasTypeScript(join('src/modules', name)) && !excluded.has(name),
    );

    // Twenty-three module rows in PDD §4; these are the ones that have code.
    expect(measured).toEqual([
      // P79 · advertising.
      'ads',
      'ai',
      'analytics',
      'business',
      // P90 · `CMS-1`.
      'cms',
      'commerce',
      'config',
      'content',
      // P45 · `CS-1`..`CS-3`, `CS-7`.
      'costshare',
      // P65 · `DATE-2`.
      'dating',
      'entitlement',
      'event',
      'feed',
      'flags',
      // P58 · `RPS-3`, `RPS-5`, `RPS-6`.
      'game',
      'geo',
      // P42 · `GRP-1`..`GRP-3`.
      'group',
      'identity',
      'monetization',
      'notification',
      'profile',
      // P44 · `RST-4` venue bookings, opened ahead of P81's Restaurant Suite.
      'restaurant',
      // P48 · `RSVP-1`.
      'rsvp',
      'search',
      // P80 · `SVC-1`.
      'services',
      'social',
      'taxonomy',
      // TASK-244b · `TRN-*` tournaments.
      'tournament',
      'trust',
    ]);
  });

  it('argues for every exclusion that is not a module folder', () => {
    const folders = new Set(moduleFolderExclusions().map((name) => `src/modules/${name}/**`));
    const unexplained = excludedPaths()
      .filter((path) => !folders.has(path))
      .filter((path) => !ALLOWED_NON_MODULE_EXCLUSIONS.has(path));

    expect(
      unexplained,
      'Add the path to ALLOWED_NON_MODULE_EXCLUSIONS with the reason it is not unit-testable, ' +
        'or do not exclude it.',
    ).toEqual([]);
  });

  it('keeps every non-module exclusion pointing at something that is there', () => {
    const stale: string[] = [];

    for (const path of ALLOWED_NON_MODULE_EXCLUSIONS.keys()) {
      if (path.includes('*')) continue; // a glob; the literal paths below cover the rest
      if (!existsSync(path)) stale.push(path);
    }

    // And the two globbed directories.
    for (const dir of ['src/infra/database/scripts', 'src/migrations']) {
      if (!existsSync(dir) || !statSync(dir).isDirectory()) stale.push(dir);
    }

    expect(stale).toEqual([]);
  });

  it('holds the floor at 80% on all four measures', () => {
    // CLAUDE.md states one number. A threshold quietly lowered to make a run
    // green is the other way a coverage gate stops meaning anything.
    expect(coverage().thresholds).toEqual({
      statements: 80,
      branches: 80,
      functions: 80,
      lines: 80,
    });
  });
});
