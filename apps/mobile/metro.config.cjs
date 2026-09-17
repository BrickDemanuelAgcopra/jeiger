/**
 * Metro, for a pnpm workspace.
 *
 * Two changes to Expo's default, and both are required rather than tuning:
 *
 * 1. **`watchFolders` includes the repo root.** `@jeiger/ui-native`,
 *    `@jeiger/contracts` and `@jeiger/config` ship TypeScript *source* rather
 *    than a build, so Metro has to traverse outside `apps/mobile` to resolve
 *    them — and has to watch them, or an edit to a shared component does not
 *    reload.
 * 2. **`nodeModulesPaths` includes the root store.** `node-linker=isolated`
 *    means a transitive dependency of a workspace package is not hoisted into
 *    `apps/mobile/node_modules`; Metro's default resolver only walks upward
 *    from the project, which finds the root `node_modules` but not the
 *    per-package ones. Listing both is what makes `lucide-react-native` —
 *    a dependency of `ui-native`, not of this app — resolvable.
 *
 * `unstable_enablePackageExports` is on because `@jeiger/ui-native` publishes
 * `./theme` and `./stories` through `exports`, and without it Metro resolves
 * the subpath as a file path that does not exist.
 *
 * 3. **`ws` resolves to nothing** (P63). `@colyseus/sdk`'s WebSocket transport
 *    does `globalThis.WebSocket || NodeWebSocket`, importing `ws` for Node.
 *    `ws` publishes `exports` with a `browser` condition, but Metro applies
 *    only `require`, `import` and `react-native` on a phone, so package
 *    exports hand it `wrapper.mjs` — the Node build, whose `net`, `tls` and
 *    `zlib` imports have no resolution here and stop the export at 3,000
 *    modules in. React Native has a global `WebSocket`, so the fallback is
 *    never reached; an empty module is what the browser shim would have been.
 */

const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];
config.resolver.unstable_enablePackageExports = true;

/** Packages whose only purpose is a Node fallback the runtime already covers. */
const EMPTY_ON_DEVICE = new Set(['ws']);

const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (EMPTY_ON_DEVICE.has(moduleName)) return { type: 'empty' };
  return (defaultResolveRequest ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
