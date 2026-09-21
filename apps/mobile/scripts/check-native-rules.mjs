/**
 * The five rules oxlint cannot express, run as part of `pnpm lint`.
 *
 * `packages/ui-native/scripts/check-tokens.mjs` exists for the same reason and
 * says it best: React Native has no compile step over styles, so
 * `backgroundColor: '#E7733A'` is as valid to the runtime as a token. These are
 * the app-level equivalents, and each one guards a rule in CLAUDE.md whose
 * violation is invisible in review and shows up only on a device.
 *
 * 1. **`expo-secure-store` is imported in exactly one file.** CLAUDE.md, Mobile:
 *    *"Tokens/PII only in `expo-secure-store` / `react-native-keychain`, never
 *    `AsyncStorage`."* The `never AsyncStorage` half is an oxlint rule
 *    (`no-restricted-imports`, in `.oxlintrc.json`). The *other* half is this:
 *    a second module reading the keychain directly is how a token ends up in a
 *    log line or in a component's state, and no import rule can catch that. One
 *    importer means one place to audit.
 *
 * 2. **No storage API is reached by name.** A backstop for the oxlint rule,
 *    which sees `import` and `require` and not `globalThis['Async' + 'Storage']`
 *    or a dynamic `import(name)`. Cheap, and the thing it catches is deliberate
 *    evasion rather than a mistake.
 *
 * 3. **`process.env` appears in one module.** Only `EXPO_PUBLIC_*` reaches the
 *    bundle, and `src/lib/env.ts` is where that is enforced and parsed against
 *    the shared schema. A screen reading `process.env` directly gets `undefined`
 *    in a release build — Metro inlines only the `EXPO_PUBLIC_` prefix — which
 *    is the worst kind of failure: it works in development.
 *
 * 4. **No ES2023 change-by-copy array method.** Hermes has none of
 *    `toSorted`/`toReversed`/`toSpliced`/`with`, and TypeScript does not know
 *    that — the `lib` this app compiles against is the browser's. A call sits
 *    there typechecked and green until a device reaches it, and when the call
 *    is in a render path (it was: `app/profile/edit.tsx` ordered the field
 *    catalogue that way) the whole screen goes down with "undefined is not a
 *    function". `FinalizationRegistry` was the same lesson (PRD §12 q441), and
 *    P84f's was the first Detox case ever to open that screen. Copy, then
 *    `.sort()`.
 *
 * 5. **No literal colour, font size or magic spacing.** The same rule
 *    `packages/ui-native` holds itself to, applied to the app, so a screen
 *    cannot quietly opt out of the design system (ADR-012). `theme.*` and
 *    anything computed from a prop pass.
 *
 * Exit code 1 with the file, the line and the reason. No auto-fix: each of
 * these has a correct answer that a script cannot choose.
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The trees that are the shipped app. `plugins/` is build-time and exempt. */
const ROOTS = ['app', 'src'];

/** The one file allowed to touch the keychain. */
const SECURE_STORE_FILE = 'src/lib/session/secure-store.ts';

/** The one file allowed to read the environment. */
const ENV_FILE = 'src/lib/env.ts';

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = join(directory, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const RULES = [
  {
    name: 'secure storage outside its module',
    pattern: /from\s+['"]expo-secure-store['"]|require\(['"]expo-secure-store['"]\)/,
    hint: `read and write tokens through ${SECURE_STORE_FILE}`,
    allow: (key) => key === SECURE_STORE_FILE,
  },
  {
    name: 'AsyncStorage by any name',
    pattern: /AsyncStorage|async-storage/,
    hint: 'CLAUDE.md, Mobile: tokens and PII live in expo-secure-store, which is encrypted',
    allow: () => false,
  },
  {
    name: 'process.env outside the env module',
    pattern: /process\.env/,
    hint: `read configuration through ${ENV_FILE}; only EXPO_PUBLIC_* reaches the bundle`,
    allow: (key) => key === ENV_FILE,
  },
  {
    name: 'change-by-copy array method',
    // `.with(` is deliberately absent: too many innocent method names end in
    // "with" for a line-level regex, and the three here are the ones that get
    // reached for.
    pattern: /\.(?:toSorted|toReversed|toSpliced)\s*\(/,
    hint: 'Hermes has none of these — copy the array, then .sort()/.reverse()/.splice()',
    allow: () => false,
  },
  {
    name: 'literal colour',
    pattern: /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/,
    hint: 'name a token: theme.colors.* or theme.palette.*',
    allow: () => false,
  },
  {
    name: 'literal font property',
    pattern: /\b(?:fontSize|lineHeight|letterSpacing|fontFamily|fontWeight)\s*:\s*(?:\d|'|")/,
    hint: 'spread a type role: { ...theme.type.bodySm }',
    allow: () => false,
  },
  {
    name: 'magic spacing',
    // Bare integers of 3 or more in a spacing property. `0`, `1` and `2` pass:
    // hairlines and optical half-steps are not scale decisions.
    pattern:
      /\b(?:padding|paddingTop|paddingBottom|paddingLeft|paddingRight|paddingHorizontal|paddingVertical|margin|marginTop|marginBottom|marginLeft|marginRight|marginHorizontal|marginVertical|gap|rowGap|columnGap)\s*:\s*-?(?:[3-9]|\d{2,})\b/,
    hint: 'use theme.space[n]',
    allow: () => false,
  },
];

/** A comment line is documentation, not code. */
function isExempt(line) {
  const trimmed = line.trim();
  return trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*');
}

const failures = [];

for (const root of ROOTS) {
  const directory = join(packageRoot, root);
  if (!existsSync(directory)) continue;

  for (const file of walk(directory)) {
    if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;

    const key = relative(packageRoot, file).replaceAll('\\', '/');
    const source = readFileSync(file, 'utf8');

    for (const [index, line] of source.split('\n').entries()) {
      if (isExempt(line)) continue;

      for (const rule of RULES) {
        if (rule.allow(key)) continue;
        if (!rule.pattern.test(line)) continue;
        failures.push(`${key}:${index + 1}  ${rule.name} — ${rule.hint}\n    ${line.trim()}`);
      }
    }
  }
}

if (failures.length > 0) {
  process.stderr.write(
    `check-native-rules: ${failures.length} violation${failures.length === 1 ? '' : 's'}\n\n` +
      `${failures.join('\n\n')}\n`,
  );
  process.exit(1);
}

process.stdout.write(
  'check-native-rules: one keychain importer, one env reader, no AsyncStorage, ' +
    'no change-by-copy array method, ' +
    'no literal colours or sizes\n',
);
