import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every utility this app names has to exist (`PLAN-2`, ADR-012).
 *
 * ## Why this test is here at all
 *
 * `packages/ui` has had one since P04b and it is what keeps the design system
 * honest there. `apps/web` did not, and P28 and P29 both shipped
 * `text-heading-lg`, `text-heading-md` and `text-heading-sm` — **none of which
 * is a utility**. The real names are `type-h1`, `type-h2` and `type-h3`: the
 * preset emits typography as `@utility type-*`, not as `text-*`. Compiling
 * `@apply text-heading-lg` against the preset reports "Cannot apply unknown
 * utility class", so those class names had been inert since the day they were
 * written — 49 of them across 30 files, every heading in the consumer app
 * rendering at the browser's default size instead of the design system's.
 *
 * Nothing caught it because Tailwind does not fail a build over a class it does
 * not recognise; it simply emits nothing. The only way to notice is to ask, and
 * this asks.
 *
 * ## How it asks
 *
 * The same way `packages/ui/test/tokens.test.ts` does: collect every class-like
 * string literal from the source, write one `@apply` rule per class, and
 * compile the sheet with the real Tailwind CLI. The CLI reports one unknown
 * utility and stops, so the loop drops the offender and retries — reporting
 * every one at once is the difference between one fix and a dozen cycles.
 */

const appRoot = resolve(import.meta.dirname, '../..');
const repoRoot = resolve(appRoot, '../..');
const presetPath = resolve(repoRoot, 'packages/config/tailwind/preset.css');

/** The CLI, resolved through the store — `apps/web` does not depend on it directly. */
function tailwindCli(): string | undefined {
  const store = resolve(repoRoot, 'node_modules/.pnpm');
  const match = readdirSync(store).find((entry) => entry.startsWith('@tailwindcss+cli@'));
  if (match === undefined) return undefined;
  return join(store, match, 'node_modules/@tailwindcss/cli/dist/index.mjs');
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith('.tsx') || full.endsWith('.ts') ? [full] : [];
  });
}

/**
 * Class names this app uses that are not utilities and are not meant to be.
 *
 * Each is defined in `globals.css` or in `@jeiger/ui`'s stylesheet, which the
 * probe sheet does not import — it imports the preset, because a utility is
 * what this test is asking about.
 */
const NON_UTILITY = new Set([
  'group',
  'jg-skip-link',
  'jg-masonry',
  'jg-masonry-item',
  'jg-menu',
  'jg-menu-item',
  'jg-menu-separator',
  'jg-placeholder',
  // TASK-182: a rating star's filled copy (`@jeiger/ui` tokens.css, `.jg-star-fill`).
  'jg-star-fill',
]);

describe('every utility apps/web names resolves', () => {
  it('compiles when each class is applied through the real Tailwind', () => {
    const cli = tailwindCli();
    // The CLI is a transitive dependency; if the store layout ever changes this
    // skips loudly rather than passing on a check it did not run.
    expect(cli, 'the Tailwind CLI should be resolvable from the pnpm store').toBeDefined();
    if (cli === undefined) return;

    /* ------------------------------------------------ collect the candidates */

    // A token that looks like a utility: at least one `-`, or a known bare one.
    const utilityish = /^[a-z][a-z0-9]*(?:-[a-z0-9[\]()#%./_-]+)+$/;
    const candidates = new Set<string>();

    /*
     * Only `className="…"`, and only double-quoted.
     *
     * `packages/ui` also reads single-quoted literals because its classes live
     * inside `cn(…)` and `cva` arrays. Here that shape over-collects badly —
     * module specifiers (`next-intl/server`), header names (`x-nonce`), icon
     * names (`message-circle`) and CSP directives (`strict-dynamic`) are all
     * hyphenated lower-case strings indistinguishable from utilities. A
     * double-quoted JSX attribute value, by contrast, is a class list or it is
     * data that never looks like one.
     *
     * The `cn(…)` call sites this misses are covered by the second assertion,
     * which names the actual mistake rather than compiling everything.
     */
    for (const file of sourceFiles(join(appRoot, 'src'))) {
      const source = readFileSync(file, 'utf8');
      for (const [, literal] of source.matchAll(/className="([^"\n]*)"/g)) {
        if (literal === undefined) continue;

        const parts = literal.trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) continue;
        // Prose is excluded by requiring *every* token to look like a utility.
        if (!parts.every((part) => utilityish.test(part))) continue;
        for (const part of parts) if (!NON_UTILITY.has(part)) candidates.add(part);
      }
    }

    expect(candidates.size).toBeGreaterThan(50);

    /* ------------------------------------------------------- compile them all */

    // Inside `packages/ui`, which can resolve `tailwindcss` — `apps/web` has it
    // as a devDependency too, but the preset's own relative imports resolve
    // from wherever the input file lives.
    const workDir = mkdtempSync(join(appRoot, '.tw-'));
    try {
      const input = join(workDir, 'input.css');
      const output = join(workDir, 'output.css');

      const compile = (classes: readonly string[]): string => {
        writeFileSync(
          input,
          [
            "@import 'tailwindcss';",
            `@import '${presetPath.replaceAll('\\', '/')}';`,
            ...classes.map((cls, index) => `.probe-${index} { @apply ${cls}; }`),
            '',
          ].join('\n'),
        );
        try {
          return execFileSync(process.execPath, [cli, '-i', input, '-o', output], {
            cwd: appRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch (error) {
          const failure = error as { stdout?: string; stderr?: string };
          return [failure.stdout, failure.stderr ?? String(error)].filter(Boolean).join('\n');
        }
      };

      const remaining = [...candidates];
      const unknown: string[] = [];
      for (let attempt = 0; attempt <= candidates.size; attempt += 1) {
        const found = /unknown utility class `([^`]+)`/.exec(compile(remaining))?.[1];
        if (found === undefined) break;
        unknown.push(found);
        const index = remaining.indexOf(found);
        if (index === -1) break;
        remaining.splice(index, 1);
      }

      expect(
        unknown,
        'these class names resolve to no utility — typography is `type-*`, not `text-*`',
      ).toStrictEqual([]);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('names no heading class that does not exist', () => {
    // The specific mistake, asserted directly as well: the compile above is
    // slow and thorough, and this one names the thing that actually went wrong
    // so a failure is legible without reading the CLI's output.
    const offenders: string[] = [];
    for (const file of sourceFiles(join(appRoot, 'src'))) {
      for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
        if (/\btext-(?:heading|body|title)-/.test(line)) {
          offenders.push(`${relative(appRoot, file).replaceAll('\\', '/')}:${index + 1}`);
        }
      }
    }

    expect(offenders, 'use `type-h1`/`type-h2`/`type-h3`/`type-body-sm`').toStrictEqual([]);
  });
});
