/**
 * TASK-148b · every file a package's unit tests read from outside the package
 * is a turbo input of that package's `test` task.
 *
 * Since TASK-148b a pull request's `test` results are replayed from a turbo
 * cache that outlives the job. Turbo hashes a package's own files and its
 * workspace dependencies' task hashes — not a file a test opens by path from
 * another package. `apps/admin` checks that its consoles ask what the API's
 * controllers ask by reading `apps/api/src/…`, and does not depend on
 * `@jeiger/api`: a pull request that changed only such a controller replayed
 * the old green result. The prod review of PR #141 named it; this holds it.
 *
 * The scan is static and deliberately small. In every test file of every
 * package but `apps/api` (whose unit tests CI runs uncached, through
 * `test:cov:blob`), it evaluates each `resolve(…)`/`join(…)` whose first
 * argument is the test's own directory, `process.cwd()` (the package, under
 * vitest and jest) or a `const` bound to one, as far as its leading string
 * literals reach. A path that leaves the package is a read: a file, or — when
 * the path is a directory or the call goes on with a variable — everything
 * under it. A file that binds the repository root (or another ancestor) reads
 * by repo-relative strings, so there every string literal naming an existing
 * repo path is a read too. A read is covered by a `$TURBO_ROOT$` input of the
 * package's `test` task, or by lying in a workspace dependency (whose `build`
 * hash the `test` hash already includes, `^build`). `node_modules` is not a
 * read: installed packages reach the hash through the lockfile.
 *
 * A read this scan cannot evaluate is not reported, so the second test pins
 * reads it must keep finding — a scan that stops seeing them fails there.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '../../../..');
const posix = (path: string): string => path.split(sep).join('/');

interface Workspace {
  readonly name: string;
  /** Repo-relative, e.g. `apps/admin`. */
  readonly dir: string;
  readonly dependencies: readonly string[];
  /** The `test` inputs, repo-relative; `$TURBO_DEFAULT$` and negations left out. */
  readonly inputs: readonly string[];
}

interface Read {
  readonly file: string;
  readonly line: number;
  /** Repo-relative. */
  readonly target: string;
  /** Everything under `target`, not the one file. */
  readonly subtree: boolean;
}

const workspaces: Workspace[] = ['apps', 'packages']
  .flatMap((group) =>
    readdirSync(join(repoRoot, group))
      .map((name) => `${group}/${name}`)
      .filter((dir) => existsSync(join(repoRoot, dir, 'package.json'))),
  )
  .filter((dir) => dir !== 'apps/api')
  .toSorted()
  .map((dir) => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, dir, 'package.json'), 'utf8')) as {
      name: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const turboPath = join(repoRoot, dir, 'turbo.json');
    const turbo = existsSync(turboPath)
      ? (JSON.parse(readFileSync(turboPath, 'utf8')) as {
          tasks?: Record<string, { inputs?: string[] }>;
        })
      : {};
    return {
      name: manifest.name,
      dir,
      dependencies: Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })
        .filter(([, range]) => range.startsWith('workspace:'))
        .map(([name]) => name),
      inputs: (turbo.tasks?.['test']?.inputs ?? [])
        .filter((input) => input !== '$TURBO_DEFAULT$' && !input.startsWith('!'))
        .map((input) =>
          input.startsWith('$TURBO_ROOT$/')
            ? input.slice('$TURBO_ROOT$/'.length)
            : posix(relative(repoRoot, resolve(repoRoot, dir, input))),
        ),
    };
  });

const SKIPPED_DIRS = new Set(['node_modules', '.next', 'dist', 'build', 'coverage', '.turbo']);

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : walk(join(dir, entry.name));
    return /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name) ? [join(dir, entry.name)] : [];
  });
}

/** Every file under `test/`, and every `*.test.*`/`*.spec.*` under `src/`. */
const testFiles = (workspace: Workspace): string[] => [
  ...walk(join(repoRoot, workspace.dir, 'test')),
  ...walk(join(repoRoot, workspace.dir, 'src')).filter((file) => /\.(test|spec)\./.test(file)),
];

/** The index just past the string literal opening at `start`. */
function skipString(source: string, start: number): number {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length && source[index] !== quote) {
    index += source[index] === '\\' ? 2 : 1;
  }
  return index + 1;
}

/** The top-level arguments of the call whose `(` is at `open`, as source text. */
function callArguments(source: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let from = open + 1;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index] ?? '';
    if (char === "'" || char === '"' || char === '`') {
      index = skipString(source, index) - 1;
    } else if ('([{'.includes(char)) {
      depth += 1;
    } else if (')]}'.includes(char)) {
      depth -= 1;
      if (depth === 0) {
        args.push(source.slice(from, index));
        break;
      }
    } else if (char === ',' && depth === 1) {
      args.push(source.slice(from, index));
      from = index + 1;
    }
  }
  return args.map((arg) => arg.trim()).filter((arg) => arg !== '');
}

/** The value of a plain string literal, or undefined for anything else. */
function literal(text: string): string | undefined {
  const match = /^(?:'([^'\\]*)'|"([^"\\]*)"|`([^`\\$]*)`)$/.exec(text);
  return match === null ? undefined : (match[1] ?? match[2] ?? match[3]);
}

const CALL = /(?<![\w$.])(?:path\.)?(?:resolve|join)\(/g;
const BINDING = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?=(?:path\.)?(?:resolve|join)\()/g;

function reads(workspace: Workspace, file: string): Read[] {
  const source = readFileSync(file, 'utf8');
  const packageDir = join(repoRoot, workspace.dir);
  const own = posix(relative(repoRoot, file));
  const lineOf = (index: number): number => source.slice(0, index).split('\n').length;

  const bindings = new Map<string, string>();
  const evaluate = (open: number): { path: string; dynamic: boolean } | undefined => {
    const [first, ...rest] = callArguments(source, open);
    const base =
      first === 'import.meta.dirname' ||
      first === '__dirname' ||
      first === 'dirname(fileURLToPath(import.meta.url))'
        ? dirname(file)
        : first === 'process.cwd()'
          ? packageDir
          : bindings.get(first ?? '');
    if (base === undefined) return undefined;
    const parts: string[] = [];
    for (const arg of rest) {
      const value = literal(arg);
      if (value === undefined) return { path: resolve(base, ...parts), dynamic: true };
      parts.push(value);
    }
    return { path: resolve(base, ...parts), dynamic: false };
  };

  // `const X = resolve(…)`, in source order, so a binding can build on one above it.
  for (const match of source.matchAll(BINDING)) {
    const open = source.indexOf('(', match.index + match[0].length);
    const value = evaluate(open);
    if (value !== undefined && !value.dynamic) bindings.set(match[1] ?? '', value.path);
  }

  const found: Read[] = [];
  let readsByRepoPath = false;
  const record = (index: number, path: string, dynamic: boolean): void => {
    const target = posix(relative(repoRoot, path));
    if (target.split('/').includes('node_modules')) return;
    const subtree = dynamic || (existsSync(path) && statSync(path).isDirectory());
    found.push({ file: own, line: lineOf(index), target, subtree });
  };

  for (const match of source.matchAll(CALL)) {
    const value = evaluate(match.index + match[0].length - 1);
    if (value === undefined) continue;
    const fromPackage = relative(packageDir, value.path);
    const leaves = fromPackage.startsWith('..') || isAbsolute(fromPackage);
    if (!leaves) continue;
    const toPackage = relative(value.path, packageDir);
    // An ancestor of the package (the repository root, as a rule) is a base
    // that the file reads through by repo-relative strings, not a read itself.
    if (!toPackage.startsWith('..') && !isAbsolute(toPackage)) {
      expect(value.path, `${own} binds an ancestor other than the repository root`).toBe(repoRoot);
      readsByRepoPath = true;
      continue;
    }
    record(match.index, value.path, value.dynamic);
  }

  if (readsByRepoPath) {
    for (const match of source.matchAll(/'([^'\\\n]+)'|"([^"\\\n]+)"/g)) {
      const value = match[1] ?? match[2] ?? '';
      if (!/^[\w.-]+(\/[\w.@[\]()-]+)*$/.test(value) || !/[/.]/.test(value)) continue;
      if (value.startsWith('.') || !existsSync(join(repoRoot, value))) continue;
      if (posix(value).startsWith(`${workspace.dir}/`)) continue;
      record(match.index, join(repoRoot, value), false);
    }
  }

  return found;
}

const globPattern = (glob: string): RegExp =>
  new RegExp(
    `^${glob
      .split(/(\*\*|\*)/)
      .map((part) =>
        part === '**'
          ? '.*'
          : part === '*'
            ? '[^/]*'
            : part.replaceAll(/[.+?^${}()|[\]\\]/g, '\\$&'),
      )
      .join('')}$`,
  );

function covered(workspace: Workspace, read: Read): boolean {
  const inDependency = workspaces.some(
    (other) =>
      workspace.dependencies.includes(other.name) && read.target.startsWith(`${other.dir}/`),
  );
  if (inDependency) return true;
  return workspace.inputs.some((input) => {
    if (input.endsWith('/**')) {
      const root = input.slice(0, -'/**'.length);
      if (read.target === root || read.target.startsWith(`${root}/`)) return true;
    }
    return !read.subtree && globPattern(input).test(read.target);
  });
}

const label = (read: Read): string =>
  `${read.file}:${String(read.line)} reads ${read.target}${read.subtree ? '/**' : ''}`;

const scanned = new Map(
  workspaces.map((workspace) => [
    workspace.dir,
    testFiles(workspace).flatMap((file) => reads(workspace, file)),
  ]),
);

describe('turbo `test` inputs', () => {
  it('name every file outside its package a package’s tests read', () => {
    const uncovered = workspaces.flatMap((workspace) =>
      (scanned.get(workspace.dir) ?? [])
        .filter((read) => !covered(workspace, read))
        .map((read) => label(read)),
    );

    expect(
      uncovered,
      'Add the target as a `$TURBO_ROOT$/…` input of `test` in that package’s turbo.json ' +
        '(`"extends": ["//"]`, inputs starting with `$TURBO_DEFAULT$`), or a cached result ' +
        'is replayed after the file it read has changed.',
    ).toEqual([]);
  });

  it('keep `$TURBO_DEFAULT$` wherever a package names its own inputs', () => {
    // Without it the package's own sources stop being inputs at all.
    const shortfalls = workspaces
      .filter((workspace) => existsSync(join(repoRoot, workspace.dir, 'turbo.json')))
      .filter((workspace) => {
        const turbo = JSON.parse(
          readFileSync(join(repoRoot, workspace.dir, 'turbo.json'), 'utf8'),
        ) as { extends?: string[]; tasks?: Record<string, { inputs?: string[] }> };
        const inputs = turbo.tasks?.['test']?.inputs;
        return (
          turbo.extends?.[0] !== '//' ||
          (inputs !== undefined && !inputs.includes('$TURBO_DEFAULT$'))
        );
      })
      .map((workspace) => workspace.dir);

    expect(shortfalls).toEqual([]);
  });

  it('still sees the reads the PR #141 review named, so a green run means something', () => {
    const targets = (dir: string): string[] =>
      (scanned.get(dir) ?? []).map((read) => `${read.target}${read.subtree ? '/**' : ''}`);

    expect(workspaces.map((workspace) => workspace.dir)).toContain('apps/admin');
    expect(targets('apps/admin')).toEqual(
      expect.arrayContaining([
        'apps/api/src/modules/ads/**',
        'apps/api/src/modules/commerce/coins/admin-coin-packs.controller.ts',
        'apps/api/src/modules/notification/campaigns/campaigns.controller.ts',
        'docs/tasks/pending/**',
        'docs/jeiger-feature-map.md',
      ]),
    );
    expect(targets('apps/business')).toEqual(
      expect.arrayContaining([
        'apps/api/src/modules/monetization/sdk/**',
        'apps/api/src/modules/notification/seed/receptionist-copy.ts',
      ]),
    );
    expect(targets('apps/mobile')).toContain('apps/web/messages/en.json');
    expect(targets('packages/config')).toContain('apps/web/.env.example');
  });
});
