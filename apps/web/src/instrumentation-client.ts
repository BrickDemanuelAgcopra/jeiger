/**
 * Runs in the browser before any of the application's own modules (Next's
 * `instrumentation-client` convention), which makes it the one place that can
 * switch zod's JIT off before the first schema exists.
 *
 * Why it has to be this early (TASK-108g): zod 4 decides per schema, **when the
 * schema is created**, whether to compile it — `$ZodObject` reads
 * `globalConfig.jitless` in its constructor and, unless it is set, probes
 * `new Function("")`. `@jeiger/contracts` creates its schemas when its module
 * is first evaluated, and on eight routes some client chunk other than
 * `CanProvider` evaluated it first, so the probe ran before `lib/zod-config`
 * did and the CSP reported `script-src blocked eval` (red since TASK-107g).
 * `globalConfig` lives on `globalThis.__zod_globalConfig`, so setting it here
 * covers every zod copy the page loads.
 */
import '@/lib/zod-config';
