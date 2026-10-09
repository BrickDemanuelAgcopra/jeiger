/**
 * The three geocoding adapters, against a fake `fetch` (`GEO-2`).
 *
 * What is worth testing here is the *translation*, because that is where three
 * unrelated vendor shapes become one, and it is the part that cannot be checked
 * by reading the code: the field a country's ISO code lives in differs in all
 * three, and two of the three have a way of failing that looks like success.
 *
 * The response fixtures are the shapes each vendor's published documentation
 * states — Google's `status` plus `address_components`, Mapbox v6's named
 * `context`, Nominatim's flat `address` — trimmed to the fields the adapters
 * read.
 */

import { describe, expect, it } from 'vitest';

import {
  GOOGLE_GEOCODE_URL,
  GoogleGeocodingProvider,
} from '../../../src/modules/geo/geocoding/providers/google.adapter.js';
import {
  MAPBOX_FORWARD_URL,
  MapboxGeocodingProvider,
} from '../../../src/modules/geo/geocoding/providers/mapbox.adapter.js';
import { NominatimGeocodingProvider } from '../../../src/modules/geo/geocoding/providers/nominatim.adapter.js';
import { GeocodingProviderError } from '../../../src/modules/geo/geocoding/geocoding.types.js';
import { fakeFetch } from './support/fakes.js';

const TIMEOUT = 5000;

describe('GoogleGeocodingProvider', () => {
  const OK_RESULT = {
    formatted_address: '350 5th Ave, New York, NY 10118, USA',
    geometry: { location: { lat: 40.7484, lng: -73.9857 } },
    address_components: [
      { long_name: 'United States', short_name: 'US', types: ['country', 'political'] },
      { long_name: 'New York', short_name: 'NY', types: ['administrative_area_level_1'] },
      { long_name: 'New York', short_name: 'New York', types: ['locality'] },
      { long_name: '10118', short_name: '10118', types: ['postal_code'] },
    ],
  };
  const OK_BODY = { status: 'OK', results: [OK_RESULT] };

  it('reads the country from short_name and everything else from long_name', async () => {
    const fetchImpl = fakeFetch([{ match: GOOGLE_GEOCODE_URL, body: OK_BODY }]);
    const provider = new GoogleGeocodingProvider('key', TIMEOUT, fetchImpl);

    expect(await provider.geocode('empire state building', 5)).toEqual([
      {
        formattedAddress: '350 5th Ave, New York, NY 10118, USA',
        coordinates: { latitude: 40.7484, longitude: -73.9857 },
        country: 'US',
        region: 'New York',
        locality: 'New York',
        postalCode: '10118',
      },
    ]);
  });

  it('treats a non-OK status as a failure even though the HTTP call succeeded', async () => {
    // The failure this exists to catch: REQUEST_DENIED arrives as HTTP 200, so
    // a response check alone would report a billing problem as "no results".
    const fetchImpl = fakeFetch([
      {
        match: GOOGLE_GEOCODE_URL,
        body: { status: 'REQUEST_DENIED', error_message: 'The provided API key is invalid.' },
      },
    ]);
    const provider = new GoogleGeocodingProvider('key', TIMEOUT, fetchImpl);

    await expect(provider.geocode('anywhere', 5)).rejects.toThrow(GeocodingProviderError);
    await expect(provider.geocode('anywhere', 5)).rejects.toThrow(/REQUEST_DENIED/u);
  });

  it('reads ZERO_RESULTS as an empty answer rather than an error', async () => {
    const fetchImpl = fakeFetch([
      { match: GOOGLE_GEOCODE_URL, body: { status: 'ZERO_RESULTS', results: [] } },
    ]);
    const provider = new GoogleGeocodingProvider('key', TIMEOUT, fetchImpl);

    expect(await provider.geocode('qqqqqq', 5)).toEqual([]);
  });

  it('drops a result with no coordinate rather than inventing 0,0', async () => {
    const fetchImpl = fakeFetch([
      {
        match: GOOGLE_GEOCODE_URL,
        body: { status: 'OK', results: [{ formatted_address: 'Nowhere', geometry: {} }] },
      },
    ]);
    const provider = new GoogleGeocodingProvider('key', TIMEOUT, fetchImpl);

    expect(await provider.geocode('nowhere', 5)).toEqual([]);
  });

  it('caps the result count itself, because Google has no limit parameter', async () => {
    const many = { status: 'OK', results: Array.from({ length: 7 }, () => OK_RESULT) };
    const fetchImpl = fakeFetch([{ match: GOOGLE_GEOCODE_URL, body: many }]);
    const provider = new GoogleGeocodingProvider('key', TIMEOUT, fetchImpl);

    expect(await provider.geocode('anywhere', 2)).toHaveLength(2);
  });

  it('reports itself unconfigured with no key, rather than failing per request', () => {
    expect(new GoogleGeocodingProvider(undefined, TIMEOUT, fakeFetch([])).isConfigured()).toBe(
      false,
    );
    expect(new GoogleGeocodingProvider('key', TIMEOUT, fakeFetch([])).isConfigured()).toBe(true);
  });

  it('turns an HTTP error into a named provider failure', async () => {
    const fetchImpl = fakeFetch([{ match: GOOGLE_GEOCODE_URL, status: 500, body: {} }]);
    const provider = new GoogleGeocodingProvider('key', TIMEOUT, fetchImpl);

    await expect(provider.geocode('anywhere', 5)).rejects.toThrow(/google: answered HTTP 500/u);
  });

  it('sends latlng for a reverse lookup', async () => {
    const fetchImpl = fakeFetch([{ match: GOOGLE_GEOCODE_URL, body: OK_BODY }]);
    const provider = new GoogleGeocodingProvider('key', TIMEOUT, fetchImpl);

    await provider.reverse({ latitude: 40.7484, longitude: -73.9857 });
    expect(fetchImpl.calls[0]?.url).toContain('latlng=40.7484%2C-73.9857');
  });
});

describe('MapboxGeocodingProvider', () => {
  const OK_BODY = {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          full_address: '350 5th Ave, New York, New York 10118, United States',
          name: 'Empire State Building',
          coordinates: { longitude: -73.9857, latitude: 40.7484 },
          context: {
            country: { name: 'United States', country_code: 'us' },
            region: { name: 'New York', region_code: 'NY' },
            place: { name: 'New York' },
            locality: { name: 'Manhattan' },
            postcode: { name: '10118' },
          },
        },
      },
    ],
  };

  it('reads the named v6 context and upper-cases the country code', async () => {
    const fetchImpl = fakeFetch([{ match: MAPBOX_FORWARD_URL, body: OK_BODY }]);
    const provider = new MapboxGeocodingProvider('token', TIMEOUT, fetchImpl);

    expect(await provider.geocode('empire state building', 5)).toEqual([
      {
        formattedAddress: '350 5th Ave, New York, New York 10118, United States',
        coordinates: { latitude: 40.7484, longitude: -73.9857 },
        country: 'US',
        region: 'New York',
        // `place` is Mapbox's city tier; `locality` is smaller and only a fallback.
        locality: 'New York',
        postalCode: '10118',
      },
    ]);
  });

  it('falls back to the feature name where there is no street address', async () => {
    const body = {
      features: [
        {
          properties: {
            name: 'Germany',
            coordinates: { longitude: 10.4, latitude: 51.1 },
            context: { country: { country_code: 'de' } },
          },
        },
      ],
    };
    const provider = new MapboxGeocodingProvider(
      'token',
      TIMEOUT,
      fakeFetch([{ match: MAPBOX_FORWARD_URL, body }]),
    );

    const [result] = await provider.geocode('germany', 5);
    expect(result?.formattedAddress).toBe('Germany');
    expect(result?.country).toBe('DE');
  });

  it('uses locality only when there is no place', async () => {
    const body = {
      features: [
        {
          properties: {
            full_address: 'Somewhere',
            coordinates: { longitude: 1, latitude: 2 },
            context: { locality: { name: 'Kreuzberg' } },
          },
        },
      ],
    };
    const provider = new MapboxGeocodingProvider(
      'token',
      TIMEOUT,
      fakeFetch([{ match: MAPBOX_FORWARD_URL, body }]),
    );

    expect((await provider.geocode('somewhere', 5))[0]?.locality).toBe('Kreuzberg');
  });

  it('sends the access token and clamps the limit to the documented ceiling', async () => {
    const fetchImpl = fakeFetch([{ match: MAPBOX_FORWARD_URL, body: { features: [] } }]);
    const provider = new MapboxGeocodingProvider('token', TIMEOUT, fetchImpl);

    await provider.geocode('anywhere', 50);
    expect(fetchImpl.calls[0]?.url).toContain('access_token=token');
    expect(fetchImpl.calls[0]?.url).toContain('limit=10');
  });

  it('is unconfigured with no token', () => {
    expect(new MapboxGeocodingProvider(undefined, TIMEOUT, fakeFetch([])).isConfigured()).toBe(
      false,
    );
  });
});

describe('NominatimGeocodingProvider', () => {
  const BASE = 'https://nominatim.example.test';
  const UA = 'JEIGER-test/1.0 (+https://jeiger.com)';

  it('is always configured — there is no credential to be missing', () => {
    expect(new NominatimGeocodingProvider(BASE, UA, TIMEOUT, fakeFetch([])).isConfigured()).toBe(
      true,
    );
  });

  it('sends the User-Agent the usage policy requires', async () => {
    const fetchImpl = fakeFetch([{ match: `${BASE}/search`, body: [] }]);
    const provider = new NominatimGeocodingProvider(BASE, UA, TIMEOUT, fetchImpl);

    await provider.geocode('berlin', 5);
    expect(fetchImpl.calls[0]?.headers['user-agent']).toBe(UA);
    expect(fetchImpl.calls[0]?.url).toContain('addressdetails=1');
  });

  it('reads an array from search and one object from reverse', async () => {
    const place = {
      lat: '52.5170365',
      lon: '13.3888599',
      display_name: 'Berlin, Deutschland',
      address: { country_code: 'de', state: 'Berlin', city: 'Berlin', postcode: '10117' },
    };
    const provider = new NominatimGeocodingProvider(
      BASE,
      UA,
      TIMEOUT,
      fakeFetch([
        { match: `${BASE}/search`, body: [place] },
        { match: `${BASE}/reverse`, body: place },
      ]),
    );

    const expected = {
      formattedAddress: 'Berlin, Deutschland',
      // Parsed to numbers — Nominatim returns coordinates as text.
      coordinates: { latitude: 52.517_036_5, longitude: 13.388_859_9 },
      country: 'DE',
      region: 'Berlin',
      locality: 'Berlin',
      postalCode: '10117',
    };

    expect(await provider.geocode('berlin', 5)).toEqual([expected]);
    expect(await provider.reverse({ latitude: 52.5, longitude: 13.4 })).toEqual([expected]);
  });

  it('reads an uncovered coordinate as no result, not as a malformed answer', async () => {
    // Nominatim answers HTTP 200 with an `error` field in the middle of an ocean.
    const provider = new NominatimGeocodingProvider(
      BASE,
      UA,
      TIMEOUT,
      fakeFetch([{ match: `${BASE}/reverse`, body: { error: 'Unable to geocode' } }]),
    );

    expect(await provider.reverse({ latitude: 0, longitude: -30 })).toEqual([]);
  });

  it('falls back through the settlement tiers OSM actually uses', async () => {
    const provider = new NominatimGeocodingProvider(
      BASE,
      UA,
      TIMEOUT,
      fakeFetch([
        {
          match: `${BASE}/search`,
          body: [
            {
              lat: '1',
              lon: '2',
              display_name: 'Somewhere small',
              address: { country_code: 'fr', province: 'Occitanie', village: 'Conques' },
            },
          ],
        },
      ]),
    );

    const [result] = await provider.geocode('conques', 5);
    expect(result?.locality).toBe('Conques');
    expect(result?.region).toBe('Occitanie');
  });

  it('tolerates a trailing slash on the configured base URL', async () => {
    const fetchImpl = fakeFetch([{ match: `${BASE}/search`, body: [] }]);
    const provider = new NominatimGeocodingProvider(`${BASE}///`, UA, TIMEOUT, fetchImpl);

    await provider.geocode('berlin', 5);
    expect(fetchImpl.calls[0]?.url.startsWith(`${BASE}/search?`)).toBe(true);
  });
});
