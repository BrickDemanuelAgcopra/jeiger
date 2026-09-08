/**
 * The two geo controllers, through a real Nest router (`GEO-1`, `GEO-2`).
 *
 * A real router rather than direct calls, because what is worth asserting is
 * the *HTTP* answer: a location that does not exist has to be a 404, a
 * capability that is switched off has to be a 503 rather than an empty result
 * set, a boundary the operator cannot upload has to be a 422 rather than a 400,
 * and a slug already taken has to be a 409. None of those is visible from the
 * service's return type.
 *
 * The services are replaced with fakes; each of them has its own file above.
 */

import { Test } from '@nestjs/testing';
import { VersioningType, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GeoController } from '../../../src/modules/geo/geo.controller.js';
import { AdminLocationsController } from '../../../src/modules/geo/locations/admin-locations.controller.js';
import {
  BoundaryTooLargeError,
  LocationConflictError,
  LocationHasChildrenError,
  LocationHierarchyError,
  LocationNotFoundError,
  LocationService,
} from '../../../src/modules/geo/locations/location.service.js';
import {
  GeocodingService,
  GeocodingUnavailableError,
} from '../../../src/modules/geo/geocoding/geocoding.service.js';
import { LocationResolver } from '../../../src/modules/geo/resolve/location-resolver.service.js';
import { RegionSettingsService } from '../../../src/modules/geo/region/region-settings.service.js';
import { LocationImportEnqueuer } from '../../../src/modules/geo/import/location-import.enqueuer.js';
import { RolesGuard } from '../../../src/modules/config/rbac/roles.guard.js';
import { AllExceptionsFilter } from '../../../src/common/filters/all-exceptions.filter.js';
import { createValidationPipe } from '../../../src/common/pipes/validation.pipe.js';

const NYC = '11111111-1111-4111-8111-111111111111';
const MISSING = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';

const LOCATION = {
  id: NYC,
  kind: 'city' as const,
  parentId: null,
  name: 'New York City',
  slug: 'new-york-city',
  code: null,
  centroid: { latitude: 40.75, longitude: -73.97 },
  hasPolygon: true,
  timezone: 'America/New_York',
  currency: 'USD',
  language: 'en',
  featured: true,
  supported: true,
  overrides: {},
  externalRef: null,
  population: 8_804_190,
  createdAt: '2026-09-08T00:00:00.000Z',
  updatedAt: '2026-09-08T00:00:00.000Z',
};

const SETTINGS = {
  locationId: NYC,
  timezone: 'America/New_York',
  currency: 'USD',
  language: 'en',
  origins: {
    timezone: 'location' as const,
    currency: 'ancestor' as const,
    language: 'default' as const,
  },
};

/** Toggles the fakes read, so one app serves every case. */
const state = {
  geocodingAvailable: true,
  geocodingError: undefined as Error | undefined,
  getError: undefined as Error | undefined,
  boundary: undefined as unknown,
  createError: undefined as Error | undefined,
  removeError: undefined as Error | undefined,
  boundaryError: undefined as Error | undefined,
};

const locations = {
  async list() {
    return { items: [LOCATION], total: 1 };
  },
  async get(id: string) {
    if (state.getError !== undefined) throw state.getError;
    if (id === MISSING) throw new LocationNotFoundError(id);
    return LOCATION;
  },
  async boundary(id: string) {
    if (id === MISSING) throw new LocationNotFoundError(id);
    return state.boundary;
  },
  async search() {
    return { radiusKm: 25, algorithm: 'geodesic' as const, results: [] };
  },
  async create() {
    if (state.createError !== undefined) throw state.createError;
    return LOCATION;
  },
  async update(id: string) {
    if (id === MISSING) throw new LocationNotFoundError(id);
    return LOCATION;
  },
  async setBoundary(id: string) {
    if (state.boundaryError !== undefined) throw state.boundaryError;
    if (id === MISSING) throw new LocationNotFoundError(id);
    return LOCATION;
  },
  async remove(id: string) {
    if (state.removeError !== undefined) throw state.removeError;
    if (id === MISSING) throw new LocationNotFoundError(id);
  },
} as unknown as LocationService;

const geocoding = {
  async geocode() {
    if (state.geocodingError !== undefined) throw state.geocodingError;
    if (!state.geocodingAvailable) throw new GeocodingUnavailableError('none');
    return { provider: 'nominatim' as const, cached: false, results: [] };
  },
  async reverse() {
    if (state.geocodingError !== undefined) throw state.geocodingError;
    if (!state.geocodingAvailable) throw new GeocodingUnavailableError('none');
    return { provider: 'nominatim' as const, cached: true, results: [] };
  },
} as unknown as GeocodingService;

const resolved: unknown[] = [];

const resolver = {
  async resolve(input: unknown) {
    resolved.push(input);
    return {
      source: 'ip' as const,
      location: null,
      path: [],
      coordinates: null,
      country: 'US',
      city: null,
      settings: SETTINGS,
    };
  },
} as unknown as LocationResolver;

const regions = {
  async forLocation() {
    return SETTINGS;
  },
} as unknown as RegionSettingsService;

const imports = {
  async enqueue() {
    return { jobId: 'job-1', source: 'https://download.geonames.org/export/dump' };
  },
} as unknown as LocationImportEnqueuer;

describe('the geo HTTP surface', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [GeoController, AdminLocationsController],
      providers: [
        { provide: LocationService, useValue: locations },
        { provide: GeocodingService, useValue: geocoding },
        { provide: LocationResolver, useValue: resolver },
        { provide: RegionSettingsService, useValue: regions },
        { provide: LocationImportEnqueuer, useValue: imports },
      ],
    })
      // The admin controller's guard is exercised by `admin-routes.e2e.test.ts`
      // against the real RBAC engine; here it would need a seeded role and a
      // token to say nothing this file is about.
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    // `@CurrentUser()` refuses a request with no principal, which in the real
    // stack the global `JwtAuthGuard` has already attached. One line is closer
    // to that than overriding the parameter decorator would be.
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { id: ACTOR };
      next();
    });
    // The real pipe and the real filter, so the bodies here are the ones a
    // client actually receives.
    app.useGlobalPipes(createValidationPipe());
    app.useGlobalFilters(new AllExceptionsFilter());
    // The same prefix and versioning `createApp` installs.
    app.setGlobalPrefix('/api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
    server = app.getHttpServer() as Parameters<typeof request>[0];
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /geo/locations', () => {
    it('answers a page', async () => {
      const response = await request(server).get('/api/v1/geo/locations?roots=true').expect(200);
      expect(response.body).toMatchObject({ total: 1 });
    });

    it('rejects an unknown query field with field errors', async () => {
      const response = await request(server).get('/api/v1/geo/locations?featurd=true').expect(400);
      expect(response.body.fieldErrors?.[0]?.path).toBe('featurd');
    });
  });

  describe('GET /geo/locations/:id', () => {
    it('is a 404 for a location that does not exist', async () => {
      await request(server).get(`/api/v1/geo/locations/${MISSING}`).expect(404);
    });

    it('is a 400 for an id that is not a uuid', async () => {
      await request(server).get('/api/v1/geo/locations/not-a-uuid').expect(400);
    });

    it('does not turn an unrelated failure into a 404', async () => {
      state.getError = new Error('the database is unreachable');
      await request(server).get(`/api/v1/geo/locations/${NYC}`).expect(500);
      state.getError = undefined;
    });
  });

  describe('GET /geo/locations/:id/boundary', () => {
    it('answers the GeoJSON when there is one', async () => {
      state.boundary = { type: 'MultiPolygon', coordinates: [] };
      const response = await request(server)
        .get(`/api/v1/geo/locations/${NYC}/boundary`)
        .expect(200);
      expect(response.body.type).toBe('MultiPolygon');
    });

    it('is a 404 when the location has no boundary', async () => {
      state.boundary = undefined;
      await request(server).get(`/api/v1/geo/locations/${NYC}/boundary`).expect(404);
    });
  });

  describe('geocoding', () => {
    it('answers 503 when no provider is selected, rather than an empty result set', async () => {
      // The shipped default. An empty list would render as "no such address"
      // for a platform that simply has geocoding switched off.
      state.geocodingAvailable = false;
      await request(server).get('/api/v1/geo/geocode?q=berlin').expect(503);
      await request(server)
        .get('/api/v1/geo/reverse-geocode?latitude=52.5&longitude=13.4')
        .expect(503);
    });

    it('reports whether the answer came from the cache', async () => {
      state.geocodingAvailable = true;
      const forward = await request(server).get('/api/v1/geo/geocode?q=berlin').expect(200);
      expect(forward.body).toMatchObject({ provider: 'nominatim', cached: false });

      const reverse = await request(server)
        .get('/api/v1/geo/reverse-geocode?latitude=52.5&longitude=13.4')
        .expect(200);
      expect(reverse.body.cached).toBe(true);
    });

    it('refuses a coordinate off the earth', async () => {
      await request(server).get('/api/v1/geo/reverse-geocode?latitude=95&longitude=0').expect(400);
    });

    it('does not turn an unrelated failure into a 503', async () => {
      state.geocodingError = new Error('the provider answered nonsense');
      await request(server).get('/api/v1/geo/geocode?q=berlin').expect(500);
      await request(server)
        .get('/api/v1/geo/reverse-geocode?latitude=52.5&longitude=13.4')
        .expect(500);
      state.geocodingError = undefined;
    });
  });

  describe('GET /geo/resolve and /geo/region-settings', () => {
    it('separates the three sources out of a flat query string', async () => {
      // A query string cannot carry a discriminated union, so this is where the
      // shapes are told apart.
      resolved.length = 0;

      await request(server).get(`/api/v1/geo/resolve?source=saved&locationId=${NYC}`).expect(200);
      await request(server)
        .get('/api/v1/geo/resolve?source=gps&latitude=52.52&longitude=13.405')
        .expect(200);
      await request(server).get('/api/v1/geo/resolve?source=ip').expect(200);

      expect(resolved).toEqual([
        { source: 'saved', locationId: NYC },
        { source: 'gps', coordinates: { latitude: 52.52, longitude: 13.405 } },
        { source: 'ip' },
      ]);
    });

    it('falls back to the request when gps is asked for without a coordinate', async () => {
      // The client asked "where am I"; the edge may well know.
      resolved.length = 0;
      await request(server).get('/api/v1/geo/resolve?source=gps').expect(200);

      expect(resolved).toEqual([{ source: 'ip' }]);
    });

    it('resolves from the request when the caller states nothing', async () => {
      const response = await request(server).get('/api/v1/geo/resolve').expect(200);
      expect(response.body).toMatchObject({ source: 'ip', country: 'US' });
    });

    it('answers settings for a named location', async () => {
      const response = await request(server)
        .get(`/api/v1/geo/region-settings?locationId=${NYC}`)
        .expect(200);
      expect(response.body).toMatchObject({ currency: 'USD', origins: { currency: 'ancestor' } });
    });

    it('is a 404 for a location that does not exist', async () => {
      await request(server).get(`/api/v1/geo/region-settings?locationId=${MISSING}`).expect(404);
    });

    it('falls back to the request when no location is named', async () => {
      const response = await request(server).get('/api/v1/geo/region-settings').expect(200);
      expect(response.body.timezone).toBe('America/New_York');
    });
  });

  describe('/api/v1/admin/locations', () => {
    it('creates', async () => {
      state.createError = undefined;
      await request(server)
        .post('/api/v1/admin/locations')
        .send({ kind: 'country', name: 'Malta', slug: 'malta' })
        .expect(201);
    });

    it('rejects a country given a parent, through the shared schema', async () => {
      // The cross-field invariant no decorator expresses, and the reason the
      // body is validated twice.
      const response = await request(server)
        .post('/api/v1/admin/locations')
        .send({ kind: 'country', name: 'Malta', slug: 'malta', parentId: NYC })
        .expect(400);
      expect(response.body.fieldErrors?.[0]?.path).toBe('parentId');
    });

    it('rejects a non-country with no parent', async () => {
      await request(server)
        .post('/api/v1/admin/locations')
        .send({ kind: 'city', name: 'Valletta', slug: 'valletta' })
        .expect(400);
    });

    it('turns a slug collision into a 409', async () => {
      state.createError = new LocationConflictError('duplicate key value');
      await request(server)
        .post('/api/v1/admin/locations')
        .send({ kind: 'country', name: 'Malta', slug: 'malta' })
        .expect(409);
      state.createError = undefined;
    });

    it('turns a hierarchy refusal into a 400', async () => {
      state.createError = new LocationHierarchyError('A city may not be the parent of a state');
      await request(server)
        .post('/api/v1/admin/locations')
        .send({ kind: 'country', name: 'Malta', slug: 'malta' })
        .expect(400);
      state.createError = undefined;
    });

    it('turns "it still has children" into a 409', async () => {
      state.removeError = new LocationHasChildrenError(NYC);
      await request(server).delete(`/api/v1/admin/locations/${NYC}`).expect(409);
      state.removeError = undefined;
    });

    it('deletes with no content', async () => {
      await request(server).delete(`/api/v1/admin/locations/${NYC}`).expect(204);
    });

    it('accepts a Polygon boundary and promotes it', async () => {
      state.boundaryError = undefined;
      await request(server)
        .put(`/api/v1/admin/locations/${NYC}/boundary`)
        .send({
          boundary: {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 1],
                [0, 0],
              ],
            ],
          },
        })
        .expect(200);
    });

    it('refuses a Feature wrapper rather than unwrapping it', async () => {
      // A file the operator exported from the wrong menu; silently unwrapping
      // it is how the wrong boundary gets stored.
      await request(server)
        .put(`/api/v1/admin/locations/${NYC}/boundary`)
        .send({ boundary: { type: 'Feature', geometry: {}, properties: {} } })
        .expect(400);
    });

    it('clears a boundary with null', async () => {
      await request(server)
        .put(`/api/v1/admin/locations/${NYC}/boundary`)
        .send({ boundary: null })
        .expect(200);
    });

    it('turns an oversized boundary into a 422 rather than a 400', async () => {
      // Well-formed GeoJSON the server will not act on.
      state.boundaryError = new BoundaryTooLargeError(500_000, 250_000);
      await request(server)
        .put(`/api/v1/admin/locations/${NYC}/boundary`)
        .send({ boundary: null })
        .expect(422);
      state.boundaryError = undefined;
    });

    it('accepts an import and answers 202 with the job id', async () => {
      const response = await request(server)
        .post('/api/v1/admin/locations/import')
        .send({})
        .expect(202);
      expect(response.body).toMatchObject({ jobId: 'job-1' });
    });

    it('refuses an import source that is not an http(s) URL', async () => {
      await request(server)
        .post('/api/v1/admin/locations/import')
        .send({ sourceUrl: '/var/lib/geonames' })
        .expect(400);
    });
  });
});
