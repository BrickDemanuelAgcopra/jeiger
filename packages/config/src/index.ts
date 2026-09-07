/**
 * `@jeiger/config` — the shared presets and the environment contract.
 *
 * The tsconfig, oxlint, prettier and eslint presets are static files consumed
 * by path (see this package's README). Two things here are importable
 * TypeScript: the environment schema, which every deployable executes at boot,
 * and the design tokens.
 *
 * `tailwind-preset.ts` is the source of truth for every colour, size, radius,
 * shadow and motion value in JEIGER; `tailwind/preset.css` is generated from it
 * by `scripts/emit-preset-css.mjs` during `build`, because Tailwind v4 needs a
 * stylesheet while `apps/mobile` and the token tests need the values as data.
 */

export * from './env.schema.js';
export * from './env.js';
export * from './tailwind-preset.js';
export * from './color.js';
