/**
 * The middleware that finally writes `request.geo` (`GEO-2`, PDD §6 step 2).
 *
 * `buildEntitlementContext` and `buildFlagContext` have read `request.geo`
 * since P08 and nothing wrote it, so `ctx.country` was always `undefined`.
 * These tests assert both halves of the fix: that the field is written, and
 * that it is written in the shape those two builders read — **absent when
 * nothing was established**, because absent is what makes the pipeline fail
 * closed.
 */

import { describe, expect, it } from 'vitest';

import { GeoContextMiddleware } from '../../../src/modules/geo/resolve/geo-context.middleware.js';
import type { GeoAwareRequest } from '../../../src/modules/geo/resolve/geo-context.middleware.js';
import { IpGeolocationService } from '../../../src/modules/geo/ip/ip-geolocation.service.js';
import { buildEntitlementContext } from '../../../src/modules/entitlement/can/entitlement-context.js';
import { buildFlagContext } from '../../../src/modules/flags/flag-context.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { FakeConfigStore } from './support/fakes.js';

function middleware(config = new FakeConfigStore()): GeoContextMiddleware {
  return new GeoContextMiddleware(new IpGeolocationService(config as unknown as ConfigStore));
}

async function run(
  headers: Record<string, string>,
  config?: FakeConfigStore,
): Promise<GeoAwareRequest> {
  const request: GeoAwareRequest = { headers };
  let called = false;
  await middleware(config).use(request, {}, () => {
    called = true;
  });

  expect(called).toBe(true);
  return request;
}

describe('GeoContextMiddleware', () => {
  it('writes the country and city the edge established', async () => {
    const request = await run({ 'cf-ipcountry': 'de', 'cf-ipcity': 'Berlin' });

    expect(request.geo).toEqual({ country: 'DE', city: 'Berlin' });
  });

  it('writes an empty object when the edge established nothing', async () => {
    // Not `{country: undefined}`: "not established" has to be absent, because
    // `buildEntitlementContext` copies a key only when it is present.
    const request = await run({});

    expect(request.geo).toEqual({});
    expect(Object.hasOwn(request.geo ?? {}, 'country')).toBe(false);
  });

  it('writes only what was established', async () => {
    const request = await run({ 'cf-ipcountry': 'fr' });

    expect(request.geo).toEqual({ country: 'FR' });
  });

  it('feeds the country straight into the can() pipeline’s context', async () => {
    // The end of the wire this prompt connects: an edge header becomes
    // `EntitlementContext.country`, which is PDD §6 step 2's input.
    const request = await run({ 'cf-ipcountry': 'gb', 'cf-ipcity': 'London' });

    expect(buildEntitlementContext({ geo: request.geo })).toEqual({
      country: 'GB',
      city: 'London',
    });
  });

  it('feeds the same value into the flag targeting context', async () => {
    const request = await run({ 'cf-ipcountry': 'gb' });

    expect(buildFlagContext({ geo: request.geo })).toMatchObject({ country: 'GB' });
  });

  it('leaves the context empty rather than guessing when the provider is off', async () => {
    const config = new FakeConfigStore();
    config.set('geo.ip_provider', 'none');

    expect((await run({ 'cf-ipcountry': 'de' }, config)).geo).toEqual({});
  });

  it('calls next() even when the geo settings cannot be read', async () => {
    // A request must not fail because the platform could not decide where it
    // came from; it becomes an unlocatable request, which is the fail-closed
    // direction for every gated capability and harmless for everything else.
    const config = new FakeConfigStore();
    config.failing.add('geo.ip_provider');

    expect((await run({ 'cf-ipcountry': 'de' }, config)).geo).toEqual({});
  });

  it('tolerates a request object with no headers at all', async () => {
    const request: GeoAwareRequest = {};
    await middleware().use(request, {}, () => {});

    expect(request.geo).toEqual({});
  });
});
