/**
 * IP geolocation from the edge's headers (`GEO-2`).
 *
 * Every test here is about the same property, from a different angle: **an
 * unlocatable request must be visibly unlocatable**. `evaluateGeoFeatureRules`
 * and `evaluateEligibility` both refuse a restricted capability to a caller
 * with no country, so anything that quietly turns "we do not know" into a
 * two-letter code is a market restriction that can be bypassed by making the
 * edge misbehave.
 */

import { configKey } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  HeaderIpGeolocationProvider,
  NullIpGeolocationProvider,
  UNKNOWN_COUNTRY_CODES,
} from '../../../src/modules/geo/ip/header-ip.adapter.js';
import { IpGeolocationService } from '../../../src/modules/geo/ip/ip-geolocation.service.js';
import { UNLOCATED } from '../../../src/modules/geo/ip/ip-geolocation.types.js';
import { FakeConfigStore } from './support/fakes.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';

/** Cloudflare's names, which are also the catalogue's defaults. */
const HEADERS = {
  country: 'cf-ipcountry',
  region: 'cf-region-code',
  city: 'cf-ipcity',
  latitude: 'cf-iplatitude',
  longitude: 'cf-iplongitude',
};

describe('HeaderIpGeolocationProvider', () => {
  const provider = new HeaderIpGeolocationProvider(HEADERS);

  it('reads all five headers', () => {
    expect(
      provider.locate({
        'cf-ipcountry': 'de',
        'cf-region-code': 'BE',
        'cf-ipcity': 'Berlin',
        'cf-iplatitude': '52.52',
        'cf-iplongitude': '13.405',
      }),
    ).toEqual({
      country: 'DE',
      region: 'BE',
      city: 'Berlin',
      coordinates: { latitude: 52.52, longitude: 13.405 },
    });
  });

  it('resolves nothing when the edge added nothing', () => {
    expect(provider.locate({})).toEqual(UNLOCATED);
    expect(provider.locate({ 'user-agent': 'curl/8' })).toEqual(UNLOCATED);
  });

  it('reads exactly the catalogue default names, which the ingress blanks (TASK-169c)', () => {
    // infra/helm/jeiger `global.edgeHeadersCleared` is held to this same default
    // by helm-chart.test.ts: what this adapter trusts is what the edge clears.
    expect(configKey('geo.ip_headers')?.default).toEqual(HEADERS);
  });

  it('is not placed by a header geo.ip_headers does not name (TASK-169c)', () => {
    // `x-jeiger-country` is read by the web BFFs for formatting only; it must
    // never place a caller here.
    expect(provider.locate({ 'x-jeiger-country': 'US' })).toEqual(UNLOCATED);
  });

  it('drops the placeholders that mean "unknown" wearing a country code', () => {
    // Cloudflare sends XX for a client it could not place and T1 for Tor.
    for (const code of UNKNOWN_COUNTRY_CODES) {
      expect(provider.locate({ 'cf-ipcountry': code })).toEqual(UNLOCATED);
    }
  });

  it('drops a country header that is not two letters', () => {
    expect(provider.locate({ 'cf-ipcountry': 'DEU' }).country).toBeNull();
    expect(provider.locate({ 'cf-ipcountry': '12' }).country).toBeNull();
    expect(provider.locate({ 'cf-ipcountry': '' }).country).toBeNull();
  });

  it('keeps a city even when there is no country', () => {
    // Not every edge adds all five; the fields are independently nullable.
    expect(provider.locate({ 'cf-ipcity': 'Lisbon' })).toEqual({
      country: null,
      region: null,
      city: 'Lisbon',
      coordinates: null,
    });
  });

  it('needs both halves of a coordinate', () => {
    expect(
      provider.locate({ 'cf-ipcountry': 'FR', 'cf-iplatitude': '48.8' }).coordinates,
    ).toBeNull();
    expect(
      provider.locate({ 'cf-ipcountry': 'FR', 'cf-iplatitude': 'north', 'cf-iplongitude': '2.3' })
        .coordinates,
    ).toBeNull();
  });

  it('takes the first value of a repeated header, which is the edge’s own', () => {
    expect(provider.locate({ 'cf-ipcountry': ['NL', 'ZZ'] }).country).toBe('NL');
  });

  it('lower-cases the configured header name, so CF-IPCountry still matches', () => {
    const upper = new HeaderIpGeolocationProvider({ ...HEADERS, country: 'CF-IPCountry' });
    expect(upper.locate({ 'cf-ipcountry': 'IE' }).country).toBe('IE');
  });

  it('renames all five for a different edge', () => {
    const fastly = new HeaderIpGeolocationProvider({
      country: 'fastly-client-geo-country',
      region: 'fastly-client-geo-region',
      city: 'fastly-client-geo-city',
      latitude: 'fastly-client-geo-lat',
      longitude: 'fastly-client-geo-lon',
    });

    expect(fastly.locate({ 'fastly-client-geo-country': 'jp' }).country).toBe('JP');
    expect(fastly.locate({ 'cf-ipcountry': 'jp' })).toEqual(UNLOCATED);
  });
});

describe('NullIpGeolocationProvider', () => {
  it('learns nothing from any request', () => {
    expect(new NullIpGeolocationProvider().locate()).toEqual(UNLOCATED);
  });
});

function service(overrides: Record<string, unknown> = {}): {
  service: IpGeolocationService;
  config: FakeConfigStore;
} {
  const config = new FakeConfigStore();
  for (const [key, value] of Object.entries(overrides)) config.set(key, value);
  return { service: new IpGeolocationService(config as unknown as ConfigStore), config };
}

describe('IpGeolocationService', () => {
  it('reads the edge headers by default — the shipped catalogue value', async () => {
    const { service: subject } = service();

    expect(await subject.locate({ 'cf-ipcountry': 'gb' })).toMatchObject({ country: 'GB' });
  });

  it('learns nothing when the provider is none', async () => {
    const { service: subject } = service({ 'geo.ip_provider': 'none' });

    expect(await subject.locate({ 'cf-ipcountry': 'gb' })).toEqual(UNLOCATED);
  });

  it('honours renamed headers from the config row', async () => {
    const { service: subject } = service({
      'geo.ip_headers': { ...HEADERS, country: 'x-country' },
    });

    expect(await subject.locate({ 'x-country': 'se' })).toMatchObject({ country: 'SE' });
  });

  it('rebuilds the adapter when the header map changes', async () => {
    const { service: subject, config } = service();
    expect(await subject.locate({ 'cf-ipcountry': 'se' })).toMatchObject({ country: 'SE' });

    config.set('geo.ip_headers', { ...HEADERS, country: 'x-country' });
    expect(await subject.locate({ 'cf-ipcountry': 'se' })).toEqual(UNLOCATED);
    expect(await subject.locate({ 'x-country': 'se' })).toMatchObject({ country: 'SE' });
  });

  it('resolves nothing — not a guess — when the settings cannot be read', async () => {
    // The fail-closed direction: an unlocatable caller is denied every
    // geo-restricted capability, so a config outage restricts rather than opens.
    const { service: subject, config } = service();
    config.failing.add('geo.ip_provider');

    expect(await subject.locate({ 'cf-ipcountry': 'gb' })).toEqual(UNLOCATED);
  });
});
