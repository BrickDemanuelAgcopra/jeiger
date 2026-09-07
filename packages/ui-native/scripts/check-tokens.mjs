/**
 * The design-system lint rule oxlint cannot express.
 *
 * `packages/ui` enforces "no literal colour or size outside the token file" by
 * compiling every class through Tailwind. React Native has no such compile
 * step: a style is a plain object, and `backgroundColor: '#E7733A'` is as valid
 * to the runtime as a token. So the rule is enforced here, and wired into the
 * package's `lint` script so it fails the same gate as everything else.
 *
 * Four things are checked:
 *
 * 1. **No literal colour** outside `src/theme.ts` — hex, `rgb(`, `rgba(`,
 *    `hsl(`, `oklch(`. This is the one that actually protects the single token
 *    source: a hard-coded ember is invisible in review and only shows up as a
 *    wrong colour on a device.
 * 2. **No literal font property.** `fontSize: 14` bypasses the type scale.
 * 3. **No magic spacing.** A bare number in `padding`, `margin` or `gap` should
 *    be `theme.space[n]`. `0`, `1` and `2` are allowed: hairlines and optical
 *    half-steps are not scale decisions.
 * 4. **No `AsyncStorage`.** CLAUDE.md forbids it for tokens and PII, and a
 *    design-system package has no business persisting anything at all.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(packageRoot, 'src');

/** `theme.ts` is where values are allowed to be literal — that is its job. */
const TOKEN_FILE = 'src/theme.ts';

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = join(directory, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const RULES = [
  {
    name: 'literal colour',
    // A hex triplet, or any CSS colour function.
    pattern: /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/,
    hint: 'name a token: theme.colors.* or theme.palette.*',
  },
  {
    name: 'literal font property',
    pattern: /\b(?:fontSize|lineHeight|letterSpacing|fontFamily|fontWeight)\s*:\s*(?:\d|'|")/,
    hint: 'spread a type role: { ...theme.type.bodySm }',
  },
  {
    name: 'magic spacing',
    // Bare integers of 3 or more in a spacing property. Anything computed from
    // `theme.` or from a prop passes, as do 0, 1 and 2.
    pattern:
      /\b(?:padding|paddingTop|paddingBottom|paddingLeft|paddingRight|paddingHorizontal|paddingVertical|margin|marginTop|marginBottom|marginLeft|marginRight|marginHorizontal|marginVertical|gap|rowGap|columnGap)\s*:\s*-?(?:[3-9]|\d{2,})\b/,
    hint: 'use theme.space[n]',
  },
  {
    name: 'AsyncStorage',
    pattern: /AsyncStorage/,
    hint: 'CLAUDE.md forbids it; this package persists nothing',
  },
];

/**
 * Lines the rules deliberately skip.
 *
 * Only two shapes: a comment, and a `Math.round(size * 0.36)`-style expression
 * where the number is a *ratio* of a caller-supplied dimension rather than a
 * value from the scale.
 */
function isExempt(line) {
  const trimmed = line.trim();
  return trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*');
}

const failures = [];

for (const file of walk(sourceRoot)) {
  if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;

  const key = relative(packageRoot, file).replaceAll('\\', '/');
  const source = readFileSync(file, 'utf8');

  for (const [index, line] of source.split('\n').entries()) {
    if (isExempt(line)) continue;

    for (const rule of RULES) {
      // `theme.ts` is exempt from the value rules but not from AsyncStorage.
      if (key === TOKEN_FILE && rule.name !== 'AsyncStorage') continue;
      if (!rule.pattern.test(line)) continue;

      failures.push(`${key}:${index + 1}  ${rule.name} — ${rule.hint}\n    ${line.trim()}`);
    }
  }
}

if (failures.length > 0) {
  process.stderr.write(
    `check-tokens: ${failures.length} violation${failures.length === 1 ? '' : 's'}\n\n${failures.join('\n\n')}\n`,
  );
  process.exit(1);
}

process.stdout.write('check-tokens: no literal colours, sizes or storage outside src/theme.ts\n');
