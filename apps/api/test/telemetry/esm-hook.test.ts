/**
 * TASK-108x · the ESM loader hook intercepts only the instrumented modules, and
 * runs in-thread in the image.
 *
 * Half of api-core's boot (96 s of it at 0.2 CPU, the pod's request) went to an
 * off-thread hook that parsed every module the app imports; the startup probe
 * allows 120 s. These tests hold the three properties the fix depends on: the
 * include list covers every module the instrumentations patch, the in-thread
 * registration is used when Node supports it, and the image's Node does.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { describe, expect, it, vi } from 'vitest';

import {
  HOOK_EXCLUSIONS,
  INSTRUMENTED_MODULES,
  registerEsmHook,
  type EsmHookRegistrars,
} from '../../src/telemetry/esm-hook.js';

const EXPECTED_OPTIONS = {
  include: ['http', 'https', 'express', 'pino'],
  exclude: [...HOOK_EXCLUSIONS],
};

function registrars(syncSupported: boolean) {
  const fakes = {
    supportsSyncHooks: vi.fn(() => syncSupported),
    registerSyncHooks: vi.fn(),
    registerAsyncHook: vi.fn(),
  };
  return { fakes, asRegistrars: fakes as unknown as EsmHookRegistrars };
}

/**
 * The module names an instrumentation hooks. `_modules` is private in
 * `@opentelemetry/instrumentation` 0.223.0 (no public accessor exists), so it is
 * read through a cast, and an empty answer fails the test rather than passing it.
 */
function modulesOf(instrumentation: object): string[] {
  const modules = (Reflect.get(instrumentation, '_modules') ?? []) as { name: string }[];
  return modules.map((module) => module.name);
}

describe('registerEsmHook (TASK-108x)', () => {
  it('registers in-thread, with the include and exclude lists, where Node supports it', () => {
    const { fakes, asRegistrars } = registrars(true);

    expect(registerEsmHook('file:///app/dist/telemetry/otel.js', asRegistrars)).toBe('sync');
    expect(fakes.registerSyncHooks).toHaveBeenCalledWith(EXPECTED_OPTIONS);
    expect(fakes.registerAsyncHook).not.toHaveBeenCalled();
  });

  it('falls back to the off-thread hook with the same lists where it cannot', () => {
    const { fakes, asRegistrars } = registrars(false);

    expect(registerEsmHook('file:///app/dist/telemetry/otel.js', asRegistrars)).toBe('async');
    expect(fakes.registerAsyncHook).toHaveBeenCalledWith(
      '@opentelemetry/instrumentation/hook.mjs',
      'file:///app/dist/telemetry/otel.js',
      { data: EXPECTED_OPTIONS },
    );
    expect(fakes.registerSyncHooks).not.toHaveBeenCalled();
  });
});

describe('INSTRUMENTED_MODULES (TASK-108x)', () => {
  // Disabled, so constructing them patches nothing in this test process.
  const instrumentations = [
    new HttpInstrumentation({ enabled: false }),
    new ExpressInstrumentation({ enabled: false }),
    new PinoInstrumentation({ enabled: false }),
  ];

  it.each(
    instrumentations.map((instrumentation) => [
      instrumentation.instrumentationName,
      instrumentation,
    ]),
  )('covers every module %s patches', (_name, instrumentation) => {
    const modules = modulesOf(instrumentation);

    expect(modules.length).toBeGreaterThan(0);
    for (const module of modules) {
      expect(INSTRUMENTED_MODULES).toContain(module);
    }
  });

  it('keeps the circular packages out, as the second guard', () => {
    const brevo =
      'file:///app/node_modules/.pnpm/@getbrevo+brevo@6.0.3/node_modules/@getbrevo/brevo/dist/esm/errors/index.mjs';
    const temporal =
      'file:///app/node_modules/.pnpm/temporal-polyfill@1.0.5/node_modules/temporal-polyfill/chunks/options.js';

    expect(HOOK_EXCLUSIONS.some((pattern) => pattern.test(brevo))).toBe(true);
    expect(HOOK_EXCLUSIONS.some((pattern) => pattern.test(temporal))).toBe(true);
  });
});

describe('the image runs the in-thread hook (TASK-108x)', () => {
  it('pins a Node whose module.registerHooks import-in-the-middle can use (>= 24.11.1)', () => {
    const dockerfile = readFileSync(
      resolve(import.meta.dirname, '../../../../infra/docker/api.Dockerfile'),
      'utf8',
    );
    const arg = dockerfile.split('ARG NODE_IMAGE=node:')[1] ?? '';
    const [major = 0, minor = 0, patch = 0] = (arg.split('-')[0] ?? '').split('.').map(Number);

    // 24.11.1 is where nodejs/node#59929 landed on the 24 line
    // (import-in-the-middle's supportsSyncHooks). Below it the hook falls back to
    // the off-thread loader, and boot doubles again.
    expect(major).toBe(24);
    expect(minor * 1000 + patch).toBeGreaterThanOrEqual(11 * 1000 + 1);
  });
});
