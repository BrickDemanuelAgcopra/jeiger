/**
 * The ESM loader hook OpenTelemetry needs, and how little of the module graph
 * it is allowed to touch (TASK-108x).
 *
 * Instrumentation patches CommonJS through `require`; an ESM application never
 * calls it. This loader hook (`import-in-the-middle`, which
 * `@opentelemetry/instrumentation` uses for its ESM `Hook`s) is what makes
 * `import express from 'express'` patchable, so without it an ESM service
 * records no express spans at all (measured at TASK-108x: with no hook, only
 * the bare `GET` server span is left).
 *
 * **Boot cost.** Registered with no `include` list and off-thread
 * (`module.register('@opentelemetry/instrumentation/hook.mjs')`), the hook
 * parsed every module the app imports and paid a thread round-trip for each.
 * On the api-core image under `--cpus=0.2` (its 200m request, which is what a
 * pod gets on a busy node) that was 96 s to `/health/live`, against 36 s with
 * no preload at all: the boot that staging rc.7 measured at 92-116 s and that
 * the 120 s startup probe killed. With the hook limited to
 * `INSTRUMENTED_MODULES` and run in-thread (`module.registerHooks`, through
 * `import-in-the-middle/register-hooks.mjs`) it is 48 s, and the spans Jaeger
 * records for the same requests are identical.
 */

import { register as registerAsyncHook } from 'node:module';

import {
  register as registerSyncHooks,
  supportsSyncHooks,
  type RegisterHooksOptions,
} from 'import-in-the-middle/register-hooks.mjs';

/**
 * Packages the ESM loader hook must not rewrite.
 *
 * `import-in-the-middle` re-exports every binding of a module it wraps, which
 * turns a *circular* ESM package into an access before initialisation.
 * `@getbrevo/brevo` 6.0.3 is exactly that shape — `errors/index.mjs` and
 * `errors/BrevoTimeoutError.mjs` import each other, and under the hook the
 * subclass evaluates before its base class exists:
 *
 * ```
 * ReferenceError: Cannot access 'BrevoError' before initialization
 * ```
 *
 * That crashed `api-core` and `notification-worker` at boot — both run with
 * `--import ./dist/telemetry/otel.js`, in the Dockerfile as well as in
 * `pnpm start` — while `node dist/main.js` without the preload started fine.
 * Found in P10 while verifying against `infra/local`; the package arrived with
 * P09.
 *
 * A RegExp rather than the bare specifier, because it is the package's *inner*
 * modules that must be skipped and those resolve to file URLs. The cost is that
 * outbound HTTP from the Brevo SDK is not auto-instrumented; the adapter's own
 * spans and the `notification.delivery` counters are unaffected, and losing a
 * span for the secondary email provider is a great deal better than a service
 * that will not start.
 *
 * Since TASK-108x the hook intercepts only `INSTRUMENTED_MODULES`, so neither
 * package is reached any more. The exclusions stay: they are the second guard
 * if a package is ever added to the include list by a pattern, and the record
 * of why a wrapped circular package breaks a boot.
 */
export const HOOK_EXCLUSIONS: readonly RegExp[] = [
  /[\\/]@getbrevo[\\/]brevo[\\/]/u,
  /*
   * `temporal-polyfill` 1.0.5 is the same shape, and it cost the v0.2.0
   * release (P57). Its `chunks/options.js` and its siblings import each
   * other, so under the hook an array literal at module scope reaches a
   * binding the cycle has not initialised yet:
   *
   * ```
   * ReferenceError: Cannot access 'roundHalfFloor' before initialization
   * ```
   *
   * `api-core`, `api-worker` and `indexer` all crash-looped on it in staging
   * while every local check passed. `node dist/main.js` without the preload
   * starts fine, and so does importing the package on its own inside the very
   * same image - it needs the hook *and* the application module graph
   * together, which is why nothing short of running the image found it.
   *
   * It arrived with P49 (`rrule-temporal` expands an RRULE in the event IANA
   * zone) and nothing instruments it - it is arithmetic, not I/O - so the
   * exclusion costs no span at all.
   */
  /[\\/]temporal-polyfill[\\/]/u,
];

/**
 * Every module the three instrumentations in `otel.ts` patch: `http` and
 * `https` (HttpInstrumentation), `express`, `pino`. The hook intercepts these
 * and nothing else. `esm-hook.test.ts` reads each instrumentation's own module
 * list and fails when one names a module missing here, so adding an
 * instrumentation without its module cannot silently lose its spans.
 */
export const INSTRUMENTED_MODULES: readonly string[] = ['http', 'https', 'express', 'pino'];

export interface EsmHookRegistrars {
  readonly supportsSyncHooks: () => boolean;
  readonly registerSyncHooks: (options: RegisterHooksOptions) => void;
  readonly registerAsyncHook: typeof registerAsyncHook;
}

const REGISTRARS: EsmHookRegistrars = { supportsSyncHooks, registerSyncHooks, registerAsyncHook };

/**
 * Registers the hook, in-thread where Node can (`>= 22.22.3`, `>= 24.11.1`; the
 * images run 24.21.0) and off-thread otherwise, with the same include and
 * exclude lists either way. Returns which one it used.
 *
 * The in-thread form needs no message channel: `Hook()` calls from
 * `@opentelemetry/instrumentation` reach the loader directly, because both
 * resolve the same `import-in-the-middle` (3.5.2, a direct dependency of
 * `apps/api` at the version the instrumentation package resolves).
 */
export function registerEsmHook(
  parentUrl: string,
  registrars: EsmHookRegistrars = REGISTRARS,
): 'sync' | 'async' {
  const options = { include: [...INSTRUMENTED_MODULES], exclude: [...HOOK_EXCLUSIONS] };
  if (registrars.supportsSyncHooks()) {
    registrars.registerSyncHooks(options);
    return 'sync';
  }
  registrars.registerAsyncHook('@opentelemetry/instrumentation/hook.mjs', parentUrl, {
    data: options,
  });
  return 'async';
}
