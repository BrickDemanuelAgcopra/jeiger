/**
 * Turn off zod's JIT compiler, because this app ships a CSP without
 * `'unsafe-eval'`.
 *
 * ## What this fixes
 *
 * Zod 4 compiles hot schemas with `new Function` for speed. Its own config
 * documents the escape hatch —
 *
 * > `jitless`: Disable JIT schema compilation. Useful in environments that
 * > disallow `eval`.
 *
 * — and without it a `script-src` that omits `'unsafe-eval'` reports a
 * violation the first time any schema validates in the browser. That is exactly
 * what `e2e/csp.spec.ts` caught on `/`: one `script-src blocked eval`, traced
 * to zod inside the entitlement SDK's chunk.
 *
 * Zod reaches the client through `@jeiger/contracts`: `createEntitlementClient`
 * parses `/me/can`'s response with `CanResponseSchema`, and that client runs in
 * `CanProvider`. So the browser validates schemas, and must do it without
 * `eval`.
 *
 * ## Why a side-effecting module rather than a call site
 *
 * `config()` is global to a zod instance and has to run **before** any schema
 * is used. A call inside a component would run after the module graph had
 * already evaluated and possibly after a schema had compiled. Importing this
 * module for its side effect is the only ordering that is reliable, which is
 * why it exports nothing worth importing.
 *
 * Server and browser have separate module instances, so both halves import it:
 * the root layout for the server, and `src/instrumentation-client.ts` for the
 * browser — which runs before any application module. `CanProvider` importing
 * it was not early enough: zod reads `jitless` when a schema is **created**, and
 * another client chunk could evaluate `@jeiger/contracts` first (TASK-108g).
 * `CanProvider` still imports it, harmlessly, as a second line.
 *
 * ## The cost
 *
 * Validation is slower without the JIT. For this app that is the right trade:
 * the client validates one small `/me/can` response per batch, and the
 * alternative is `'unsafe-eval'` in `script-src` — which would let any injected
 * string become code and make the whole policy close to decorative.
 */

import { config } from 'zod';

config({ jitless: true });

/**
 * Exported so the import cannot be dropped as unused.
 *
 * A bare `import '@/lib/zod-config'` is a side-effect import, and both a
 * bundler's tree-shaker and a linter's no-unassigned-import rule have opinions
 * about those. Importing a value nobody reads is unambiguous to every tool.
 */
export const ZOD_JIT_DISABLED = true;
