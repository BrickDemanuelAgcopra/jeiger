/**
 * Every React Native dependency matches the Expo SDK's own compatibility matrix.
 *
 * ## The bug this exists to prevent
 *
 * CLAUDE.md says *"always install the latest stable"*, and for every other
 * package in this repo that is the right rule. For the packages an Expo SDK
 * bundles it is the wrong one, and the failure is not a warning:
 *
 * - `react-native@0.87.1` was the registry's latest when this app was
 *   scaffolded. SDK 57 bundles `0.86.3`. `@expo/metro-config` requires
 *   `react-native/rn-get-polyfills`, which 0.86 ships and 0.87 removed, so
 *   `expo export` died **after bundling 3,535 modules** with
 *   `Cannot find module '…/rn-get-polyfills'`.
 * - Worse, 0.87 replaced React Native's `AbortSignal` polyfill with a real
 *   implementation and added `static timeout`/`static any` to its *types*. Code
 *   written against 0.87's types type-checks, then throws
 *   `TypeError: AbortSignal.timeout is not a function` on 0.86 — on every
 *   request. That one was found by a downgrade, not by a test, and
 *   `test/http-deadline.test.ts` now holds it.
 *
 * A version mismatch here is not "slightly old": it is a runtime whose types
 * describe a different runtime. `expo-doctor` warns about this, but a warning
 * in a command nobody runs in CI is not a gate, so this is one.
 *
 * ## Why it checks `packages/ui-native` as well
 *
 * A workspace package pinning a different `react-native` puts two copies in the
 * graph, and the app bundles whichever one resolves first. The app is the
 * deployable, so the app is what enforces the matrix over everything it
 * bundles — which is why this lives here and not in the library.
 *
 * ## And every `@react-native/*` package tracks `react-native` itself
 *
 * A second rule, because the matrix does not name these and they drift the same
 * way. `react-native@0.86.3` depends on `@react-native/assets-registry@0.86.3`;
 * `packages/ui-native` declared `0.87.1`, so **both** were in the graph. The
 * asset registry is a module-level table — one copy registers an image and the
 * other is asked for it — so a mismatch is a `require`d asset that resolves to
 * nothing, in a build that installs cleanly and type-checks.
 *
 * ## What to do when it fails
 *
 * Take the SDK's version, not the registry's. The pin moves when Expo's does:
 * on the SDK upgrade, and not before.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = resolve(packageRoot, '..', '..');

/**
 * The matrix, read from the installed `expo` rather than from a copy.
 *
 * A second list in this repo is a list that goes stale at the next SDK bump and
 * says nothing when it does.
 */
const require = createRequire(join(packageRoot, 'package.json'));
const matrix = JSON.parse(readFileSync(require.resolve('expo/bundledNativeModules.json'), 'utf8'));

/** Everything that is bundled into the app and therefore shares one runtime. */
const MANIFESTS = [
  join(packageRoot, 'package.json'),
  join(workspaceRoot, 'packages', 'ui-native', 'package.json'),
];

/**
 * `@types/react` tracks React's *minor*, and the SDK does not carry it.
 *
 * Listed rather than silently skipped so the omission is a decision.
 */
const NOT_IN_MATRIX = new Set(['@types/react', '@types/react-dom']);

/** The one version the `@react-native/*` rule below compares against. */
const reactNative = matrix['react-native'];

const failures = [];

for (const manifest of MANIFESTS) {
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  const where = relative(workspaceRoot, manifest).replaceAll('\\', '/');

  const declared = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
    ...(pkg.peerDependencies ?? {}),
  };

  for (const [name, version] of Object.entries(declared)) {
    if (NOT_IN_MATRIX.has(name)) continue;

    /*
     * `@react-native/*` is versioned in lockstep with `react-native` and is
     * absent from the matrix, so it is checked against the pin instead.
     * `@react-native-<something>` (a community package) is a different
     * namespace and is not.
     */
    if (name.startsWith('@react-native/')) {
      if (version !== reactNative) {
        failures.push(
          `${where}  ${name}\n` +
            `    pinned   ${version}\n` +
            `    react-native is ${reactNative}, and this is versioned with it`,
        );
      }
      continue;
    }

    const bundled = matrix[name];
    if (bundled === undefined) continue;

    // The matrix writes `~4.26.0` where this repo pins `4.26.0`; the range
    // characters are Expo's tolerance, not a version, so they come off before
    // the comparison. `save-prefix=` means our side is already exact.
    const expected = bundled.replace(/^[~^]/u, '');
    if (version === expected) continue;

    failures.push(
      `${where}  ${name}\n` +
        `    pinned   ${version}\n` +
        `    SDK ${String(matrix['expo'] ?? pkg.dependencies?.expo ?? '?')} bundles ${expected}`,
    );
  }
}

if (failures.length > 0) {
  process.stderr.write(
    `check-sdk-pins: ${failures.length} ` +
      `${failures.length === 1 ? 'package does' : 'packages do'} not match the versions this ` +
      `Expo SDK was built against\n\n${failures.join('\n\n')}\n\n` +
      'Take the SDK\'s version. A newer React Native type-checks against a\n' +
      'runtime this app does not ship, and `expo export` fails or the app\n' +
      'throws on a call the polyfill does not have.\n',
  );
  process.exit(1);
}

process.stdout.write(
  `check-sdk-pins: every bundled package matches Expo SDK ${String(matrix['expo'] ?? '57')}\n`,
);
