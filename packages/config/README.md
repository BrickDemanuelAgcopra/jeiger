# @jeiger/config

Shared tooling presets and the environment contract. Built by **P02 · TASK-002**.

Two kinds of thing live here, and they are consumed differently:

| Kind                | Consumed by         | Why                                                                           |
| ------------------- | ------------------- | ----------------------------------------------------------------------------- |
| Tooling presets     | file path           | tsconfig, oxlint and prettier all resolve configuration before any build runs |
| `src/env.schema.ts` | `import` at runtime | every deployable validates its environment at boot                            |

The presets stay plain files, resolved by path. The environment schema is **compiled to `dist/`** like any
other library, because it is executed by a running service: `apps/api` imports `apiEnvSchema` from a Node
process that cannot load TypeScript. Adding a preset needs no build; changing the schema does
(`pnpm --filter @jeiger/config build`, which `turbo` runs for you through `dependsOn: ["^build"]`).

## Presets

### tsconfig — `tsconfig/*.json`

`base.json` is the repository's strictness set; the root `tsconfig.base.json` is a
one-line re-export of it, so every workspace's existing `extends: "../../tsconfig.base.json"`
keeps working.

| Preset       | Extends | For                                                                                    |
| ------------ | ------- | -------------------------------------------------------------------------------------- |
| `base.json`  | —       | strict, ESM, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`                        |
| `node.json`  | base    | any Node service; adds `types: ["node"]` and `dist`/`src`                              |
| `nest.json`  | node    | `apps/api`; decorator metadata for DI, relaxed `strictPropertyInitialization` for DTOs |
| `react.json` | base    | `packages/ui`; DOM lib and the automatic JSX runtime, **no Node globals**              |
| `next.json`  | react   | the three Next.js apps; bundler resolution, `noEmit`, `types: ["node"]`, `next` plugin |

### oxlint — `oxlint/*.json`

`base.json` carries the rule categories and plugin set; `node.json` and `react.json`
add the environment and the plugins each surface needs; `nest.json` extends `node.json`
with the two allowances a NestJS service needs (an empty decorated class _is_ a
`@Module`, and `import 'reflect-metadata'` is a polyfill with nothing to bind);
`a11y.json` extends `react.json`
with the accessibility rule set (35 `jsx-a11y` rules at `error`) that `packages/ui`
and the three Next.js apps lint with, so WCAG 2.1 AA is enforced rather than intended. Every workspace's `lint`
script points at one of them with `--config`, so the presets are the source of
truth rather than a root file that only the repository root sees. The root
`.oxlintrc.json` extends `oxlint/node.json` for editor integration.

### prettier — `prettier/index.js`

The one Prettier configuration (ADR-008). The root `prettier.config.js` re-exports
it, because Prettier's config resolution has no `extends`.

### design tokens — `src/tailwind-preset.ts` → `tailwind/preset.css`

**`src/tailwind-preset.ts` is the single place any colour, size, radius, shadow
or motion value in JEIGER is written down** (P04b · TASK-004b, imported from the
Claude Design project). `tailwind/preset.css` is _generated_ from it during
`build` and committed, because Tailwind v4 resolves `@import` before any
JavaScript runs, while `apps/mobile` and the token tests need the values as data.

```css
@import 'tailwindcss';
@import '@jeiger/config/tailwind/preset.css';
@import '@jeiger/ui/styles.css';
```

Every semantic token routes through two custom properties:

```css
--color-surface: var(--jeiger-surface, var(--jg-surface));
/*                   ^ Super Admin override   ^ design theme value */
```

Brand colour and default radius are a **central setting**, not a build-time
constant (feature map §38), so `--jeiger-*` sits _outside_ the theme blocks — an
override written once survives a light/dark flip. Dark is the default theme.

`test/tailwind.preset.test.ts` does two jobs: it fails if the committed
stylesheet has drifted from `buildPresetCss()`, and it compiles the preset with
the real Tailwind CLI to assert that the utilities, both indirection layers, the
composite type roles and the `@theme static` values all survive.

Full token reference: [`packages/ui/DESIGN.md`](../ui/DESIGN.md).

### eslint — `eslint/typed-rules.js`

ADR-008 allows typescript-eslint **only** for a specific rule oxlint does not
implement. `typedRules()` is that escape hatch, deliberately awkward to widen:
it takes `tseslint` as an argument (so this package never depends on ESLint) and
refuses to run without an explicit `files` glob and an explicit rule map.

## Environment schema

`src/env.schema.ts` declares every variable any deployable reads, grouped by
concern, and composes those groups into one schema per PDD §16 image
(`ENV_SCHEMAS`). `src/env.ts` validates:

```ts
import { apiEnvSchema, createEnvValidator, parseEnv } from '@jeiger/config';

const env = parseEnv(apiEnvSchema); // throws EnvValidationError, naming every bad key
// or, for @nestjs/config:
ConfigModule.forRoot({ validate: createEnvValidator(apiEnvSchema) });
```

Three properties the tests hold in place:

- **Fail fast, once.** A missing key kills the process at boot and the error
  names _every_ missing and invalid key at once — a deploy loop that reveals one
  variable per restart is how an outage gets long.
- **No secret in the message.** A validation error is the moment a value is most
  likely to reach a log aggregator, so only key names are reported.
- **`.env.example` cannot drift.** Every app's example file is parsed in the test
  suite and checked both ways against its schema: no required key absent, no key
  the schema does not know.

Product rules (`rps.best_of`, `costshare.pct_steps`, `masonry_featured_ratio` …)
are **not** environment variables. They live in the `config` table (PDD §21).
