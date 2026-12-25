import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ICON_NAMES } from '../src/components/icon.js';

/**
 * The acceptance test for TASK-004b: `packages/config/src/tailwind-preset.ts`
 * is the *only* place a design value is written down.
 *
 * Two failure modes, two checks:
 *
 * 1. **A literal leaks into a component.** `oklch(0.7 …)` or `padding: 13px`
 *    in a `.tsx` file is a second source of truth that no amount of review
 *    will keep in sync.
 * 2. **A class name is wrong.** Tailwind ignores a utility it does not
 *    recognise — `bg-brnad` compiles silently and renders unstyled. Feeding
 *    every class the source uses through `@apply`, which *does* error on an
 *    unknown utility, turns that into a build failure.
 */

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(packageRoot, 'src');
const presetPath = resolve(packageRoot, '../config/tailwind/preset.css');
const componentStyles = join(sourceRoot, 'styles/tokens.css');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const sourceFiles = walk(sourceRoot).filter(
  (file) => file.endsWith('.ts') || file.endsWith('.tsx'),
);

/**
 * `tokens.ts` re-exports the token tree and `fixtures/` carries demo prices, so
 * both legitimately contain literals. Everything else must not.
 */
const LITERAL_EXEMPT = new Set(['src/tokens.ts']);

describe('design values live in exactly one place', () => {
  it('finds no literal colour in any component', () => {
    // Any colour function or hex triplet. A component names a token instead.
    const colour = /\b(?:oklch|rgba?|hsla?|lab|lch|color-mix)\(|#[0-9a-fA-F]{3,8}\b/;
    const offenders: string[] = [];

    for (const file of sourceFiles) {
      const key = relative(packageRoot, file).replaceAll('\\', '/');
      if (LITERAL_EXEMPT.has(key)) continue;
      for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
        if (colour.test(line)) offenders.push(`${key}:${index + 1}  ${line.trim()}`);
      }
    }

    expect(offenders, 'colours belong in packages/config/src/tailwind-preset.ts').toStrictEqual([]);
  });

  it('finds no hard-coded length in any component', () => {
    // Arbitrary-value lengths (`p-[13px]`, `w-[220px]`) and raw CSS lengths.
    // `calc(100% - 3rem)` and percentage-based arbitrary values are allowed:
    // they are relationships to the viewport, not values from the scale.
    const length = /\[[^\]]*?\d+(?:px|rem|em)\b|:\s*\d+(?:px|rem)\b/;
    const allowedArbitrary = /\bcalc\(|\[\d+%\]|stroke-\[/;
    const offenders: string[] = [];

    for (const file of sourceFiles) {
      const key = relative(packageRoot, file).replaceAll('\\', '/');
      if (LITERAL_EXEMPT.has(key)) continue;
      for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
        if (length.test(line) && !allowedArbitrary.test(line)) {
          offenders.push(`${key}:${index + 1}  ${line.trim()}`);
        }
      }
    }

    expect(
      offenders,
      'use the spacing scale (p-4), a control token (h-(--control-md)) or add a token',
    ).toStrictEqual([]);
  });

  it('keeps the component stylesheet free of literal colours', () => {
    // `styles/tokens.css` may compose gradients, but every stop must be a token
    // — with one exception, the card scrim, whose black-to-transparent ramp is
    // theme-independent by design and documented as such.
    const css = readFileSync(componentStyles, 'utf8');
    const colours = css.match(/\b(?:oklch|rgba?|hsla?)\([^)]*\)/g) ?? [];
    const scrimOnly = colours.every((value) => /^oklch\(0 0 0 \/ [\d.]+\)$/.test(value));
    expect(colours.length === 0 || scrimOnly, `unexpected colours: ${colours.join(', ')}`).toBe(
      true,
    );
  });

  it('draws the liquid glass rim with light only: no filter, no url(), nothing over a label', () => {
    // Owner, 2026-10-21: "liquid glass without distorting the text". The rim
    // (ADR-012 §6 Liquid glass v3) is a masked gradient ring; a `filter`, a
    // `backdrop-filter: url(...)` or an SVG displacement here would refract
    // whatever the glass holds.
    const css = readFileSync(componentStyles, 'utf8');
    const start = css.indexOf('.jg-glass {');
    // Up to the accessibility fallbacks (TASK-117v), whose job is to set
    // `backdrop-filter: none`; `glass-fallback.test.ts` holds those.
    const end = css.indexOf('/* --- Glass, when the reader asks for less of it');
    expect(start).toBeGreaterThan(-1);
    const rim = css.slice(start, end);
    expect(rim).toContain('pointer-events: none');
    expect(rim).toContain('var(--glass-rim, var(--gradient-glass-rim))');
    expect(rim).not.toMatch(/(?:^|[\s;{])(?:-webkit-)?(?:backdrop-)?filter\s*:/u);
    expect(rim).not.toContain('url(');
    expect(css).not.toContain('feDisplacementMap');
  });
});

describe('every utility the source names resolves', () => {
  it('compiles when each class is applied through the real Tailwind', () => {
    // Class strings reach Tailwind from `className="…"`, `cn('…')` and `cva`
    // arrays, all of which are ordinary string literals here. Pulling the
    // literals and splitting on whitespace over-collects — prose and prop
    // values come too — so the candidates are filtered to things that look
    // like utilities, and the known non-utility class names are listed.
    const NON_UTILITY = new Set([
      'group',
      'toaster',
      'jg-masonry',
      'jg-masonry-item',
      'jg-tilt',
      'jg-aspect',
      'jg-card-scrim',
      'jg-card-text-scrim',
      'jg-arena-grid',
      'jg-arena-horizon',
      'jg-arena-uv',
      'jg-tile-shadow',
      'jg-placeholder',
      'jg-price',
      'jg-stretched',
      'jg-menu',
      'jg-menu-item',
      'jg-menu-separator',
      // TASK-182: `ReactionIcon`'s layers and the Like burst.
      'jg-reaction',
      'jg-reaction-outline',
      'jg-reaction-fill',
      'jg-burst',
      'jg-stepper',
      'jg-spinner',
      'jg-skip-link',
      'jg-glass',
      'jg-glass-control',
      'jg-glass-frame',
      'jg-glass-frame-float',
      'jg-glass-frame-tall',
      'jg-glass-frame-bar',
      'jg-glass-frame-bar-float',
      'jg-glass-frame-strip',
      'jg-glass-brand',
      'jg-glass-uv',
      'jg-glass-danger',
      // TASK-231: the logo and the mark, styled in `tokens.css`.
      'jg-logo',
      'jg-logo-stroke',
      'jg-logo-dot',
      'jg-mark-tile',
    ]);

    /** Single-word utilities, which are otherwise indistinguishable from prose. */
    const BARE_UTILITIES = new Set([
      'absolute',
      'block',
      'contents',
      'fixed',
      'flex',
      'grid',
      'hidden',
      'isolate',
      'relative',
      'sticky',
      'truncate',
      'underline',
    ]);

    /**
     * Kebab-case string literals that are domain vocabulary, not classes. Each
     * is a member of a typed union or a declared prop name, so a typo in one of
     * these is a compile error already — a stronger guarantee than this test
     * gives. `fifty-fifty` is an RPS history outcome, and `data-testid` a prop
     * key that the optional-marker `?:` keeps out of the object-key lookahead
     * above. Icon names need no entry: see `iconNames` below.
     */
    const DOMAIN_LITERALS = new Set([
      'create-meetup-event',
      'create-date-event',
      'fifty-fifty',
      'data-testid',
      // `RpsFacePart`, and the SVG attribute the sleeping `z`s grow by.
      'eyes-open',
      'eyes-happy',
      'eyes-shut',
      'eyes-x',
      'mouth-smile',
      'mouth-open',
      'mouth-sad',
      'mouth-o',
      'font-size',
    ]);

    // The value of an `icon:` key (`icon: 'calendar-heart'`) is an `IconName`,
    // not a class list, when the icon registry knows it. Only that exact
    // shape is excused: a cva `icon:` variant (`icon: 'size-10 …'`) names no
    // registered icon and is still compiled, and so is any icon name used as
    // a class anywhere else.
    const iconNames: ReadonlySet<string> = new Set(ICON_NAMES);

    const candidates = new Set<string>();
    const utilityish =
      /^(?:-?[a-z][a-z0-9]*(?:-[a-z0-9.]+)*|(?:[a-z-]+:)+.+|\[&[^\]]*\]:.+|type-[a-z-]+)$/;
    // A bare word in a string literal is far more likely to be a module
    // specifier or a prop value than a utility, so it has to earn its place:
    // either it carries class syntax, or it is on the list above.
    const classShaped = (part: string) => /[-:[\]/.]/.test(part) || BARE_UTILITIES.has(part);

    /*
     * Only the components are scanned.
     *
     * `tokens.ts` and `fixtures/` hold no markup at all, and both are full of
     * kebab-case data that looks exactly like a class name. `stories/` does
     * hold markup, but it also holds domain literals — icon names, filter ids,
     * scheme names — mixed into the same files, and no heuristic separates
     * `'map-pin'` the icon from `'map-pin'` the class. The components are what
     * ship; the stories' own classes are exercised by `pnpm --filter @jeiger/ui
     * build-storybook`, which compiles them for real.
     */
    const markupFiles = sourceFiles.filter((file) => {
      const key = relative(packageRoot, file).replaceAll('\\', '/');
      return (
        key !== 'src/tokens.ts' &&
        !key.startsWith('src/fixtures/') &&
        !key.startsWith('src/stories/')
      );
    });

    for (const file of markupFiles) {
      const source = readFileSync(file, 'utf8')
        // Import specifiers and the 'use client' directive are string literals
        // too, and neither is a class list.
        .split('\n')
        .filter((line) => !/^\s*(?:import\b|'use )/.test(line) && !/\bfrom '/.test(line))
        .join('\n');

      // Two shapes carry classes. Double quotes only ever do so as a literal
      // `className="…"` — every other double-quoted JSX attribute is data
      // (`data-slot="app-header"`, `name="chevron-down"`). Single quotes carry
      // them inside `cn(…)` and `cva` arrays, where the negative lookahead
      // drops object keys (`'more-horizontal': MoreHorizontal`) and property
      // access (`props['aria-label']`, `masonry['col-min']`).
      for (const [, plainClassName, iconKey, single] of source.matchAll(
        /className="([^"\n]*)"|(\bicon:\s*)?'([^'\n]*)'(?!\s*[:\]])/g,
      )) {
        const literal = plainClassName ?? single;
        if (literal === undefined) continue;
        if (iconKey !== undefined && iconNames.has(literal)) continue;
        // A class string is whitespace-separated tokens. Prose is excluded by
        // requiring *every* token in the literal to look like a utility.
        const parts = literal.trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) continue;
        if (!parts.every((part) => utilityish.test(part) && classShaped(part))) continue;
        for (const part of parts) {
          if (!NON_UTILITY.has(part) && !DOMAIN_LITERALS.has(part)) candidates.add(part);
        }
      }
    }

    expect(candidates.size).toBeGreaterThan(100);

    const workDir = mkdtempSync(join(packageRoot, '.tw-'));
    try {
      const input = join(workDir, 'input.css');
      const output = join(workDir, 'output.css');

      const compile = (classes: readonly string[]): string => {
        writeFileSync(
          input,
          [
            "@import 'tailwindcss';",
            `@import '${presetPath.replaceAll('\\', '/')}';`,
            // One rule per class, so an unknown utility names itself in the error.
            ...classes.map((cls, index) => `.probe-${index} { @apply ${cls}; }`),
            '',
          ].join('\n'),
        );
        // The CLI reports an unknown utility and then exits 0 *without* writing
        // the stylesheet, so the diagnostic is what has to be asserted on —
        // neither the exit code nor the presence of the output file says anything.
        try {
          return execFileSync(
            process.execPath,
            [
              join(packageRoot, 'node_modules/@tailwindcss/cli/dist/index.mjs'),
              '-i',
              input,
              '-o',
              output,
            ],
            { cwd: workDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
          );
        } catch (error) {
          const failure = error as { stdout?: string; stderr?: string };
          return [failure.stdout, failure.stderr ?? String(error)].filter(Boolean).join('\n');
        }
      };

      // Tailwind stops at the first unknown utility, so drop it and retry until
      // the sheet compiles. Reporting every offender at once is the difference
      // between one fix and a dozen edit-run cycles.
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

      expect(unknown, 'these class names resolve to no utility').toStrictEqual([]);
      expect(readFileSync(output, 'utf8')).toContain('tailwindcss v4');
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('the menu surface', () => {
  it('is opaque, so the card under an open menu never reads through it (TASK-117q)', () => {
    const css = readFileSync(componentStyles, 'utf8');
    const block = css.slice(css.indexOf('.jg-menu {'), css.indexOf('}', css.indexOf('.jg-menu {')));

    expect(block).toContain('background: var(--color-surface);');
    expect(block).not.toMatch(/glass|backdrop-filter/u);
  });
});
