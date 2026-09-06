/**
 * `@jeiger/config` — the shared presets and the environment contract.
 *
 * The tsconfig, oxlint, prettier, tailwind and eslint presets are static files
 * consumed by path (see this package's README); only the environment schema is
 * importable TypeScript, because it is the one piece every deployable executes.
 */

export * from './env.schema.js';
export * from './env.js';
