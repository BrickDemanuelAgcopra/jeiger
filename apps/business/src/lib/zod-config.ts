/**
 * Turn off zod's JIT compiler, because this console ships a CSP without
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
 * violation the first time any schema is *constructed* in the browser. That is
 * what `e2e/csp.spec.ts` caught on `/system/feature-flags`: one
 * `script-src blocked eval`, from a chunk that is zod inside
 * `@jeiger/contracts`.
 *
 * Zod reaches this console's client bundle through the shared contracts every
 * form imports — `FLAG_STATES`, `USER_STATUS_ACTIONS`, the targeting schema —
 * so the browser evaluates schema definitions and must do it without `eval`.
 * `apps/web` reached the same conclusion in P28.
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
 * the root layout for the server, `components/zod-client.tsx` for the client.
 *
 * ## The cost
 *
 * Validation is slower without the JIT. For a console that validates a handful
 * of small payloads per page view that is the right trade; the alternative is
 * `'unsafe-eval'` in `script-src`, which would let any injected string become
 * code and make the whole policy close to decorative — on the surface that can
 * ban an account and act as any user.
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
