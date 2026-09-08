/**
 * `/admin/geo-rules` and `/admin/service-areas`, through a real Nest router
 * (`GEO-1`, `GEO-2`).
 *
 * Both surfaces exist to be *written*, and both have a refusal whose status
 * code is the whole point: a rule naming a location that does not exist is a
 * **422** rather than a 404 — the rule is what was requested, and it is the
 * payload that is wrong — and a service area with two shapes is a **400** from
 * the shared schema rather than a CHECK-constraint 500.
 */

import { Test } from '@nestjs/testing';
import { VersioningType, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AdminGeoRulesController } from '../../../src/modules/geo/rules/admin-geo-rules.controller.js';
import { AdminServiceAreasController } from '../../../src/modules/geo/service-areas/admin-service-areas.controller.js';
import {
  GeoFeatureRuleNotFoundError,
  GeoFeatureRuleService,
  GeoRuleLocationNotFoundError,
} from '../../../src/modules/geo/rules/geo-feature-rule.service.js';
import {
  ServiceAreaNotFoundError,
  ServiceAreaService,
} from '../../../src/modules/geo/service-areas/service-area.service.js';
import { BoundaryTooLargeError } from '../../../src/modules/geo/locations/location.service.js';
import { RolesGuard } from '../../../src/modules/config/rbac/roles.guard.js';
import { AllExceptionsFilter } from '../../../src/common/filters/all-exceptions.filter.js';
import { createValidationPipe } from '../../../src/common/pipes/validation.pipe.js';

const LOCATION = '66666666-6666-4666-8666-000000000001';
const MISSING = '66666666-6666-4666-8666-000000000002';
const AREA = '66666666-6666-4666-8666-000000000003';
const OWNER = '66666666-6666-4666-8666-000000000004';
const ACTOR = '66666666-6666-4666-8666-0000000000aa';

const RULE = {
  id: '77777777-7777-4777-8777-000000000001',
  featureKey: 'event.create.date' as const,
  locationId: LOCATION,
  allowed: false,
  note: 'Not launched here yet.',
  updatedBy: ACTOR,
  updatedAt: '2026-09-08T00:00:00.000Z',
};

const AREA_ROW = {
  id: AREA,
  ownerType: 'business' as const,
  ownerId: OWNER,
  label: null,
  locationId: LOCATION,
  center: null,
  radiusM: null,
  hasPolygon: false,
  createdAt: '2026-09-08T00:00:00.000Z',
  updatedAt: '2026-09-08T00:00:00.000Z',
};

const state = {
  upsertError: undefined as Error | undefined,
  areaError: undefined as Error | undefined,
};

const rules = {
  async list() {
    return [RULE];
  },
  async upsert() {
    if (state.upsertError !== undefined) throw state.upsertError;
    return RULE;
  },
  async remove(id: string) {
    if (id === MISSING) throw new GeoFeatureRuleNotFoundError(id);
  },
} as unknown as GeoFeatureRuleService;

const areas = {
  async listFor() {
    return [AREA_ROW];
  },
  async get(id: string) {
    if (id === MISSING) throw new ServiceAreaNotFoundError(id);
    return AREA_ROW;
  },
  async create() {
    if (state.areaError !== undefined) throw state.areaError;
    return AREA_ROW;
  },
  async update(id: string) {
    if (state.areaError !== undefined) throw state.areaError;
    if (id === MISSING) throw new ServiceAreaNotFoundError(id);
    return AREA_ROW;
  },
  async remove(id: string) {
    if (id === MISSING) throw new ServiceAreaNotFoundError(id);
  },
} as unknown as ServiceAreaService;

describe('the geo admin surfaces', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminGeoRulesController, AdminServiceAreasController],
      providers: [
        { provide: GeoFeatureRuleService, useValue: rules },
        { provide: ServiceAreaService, useValue: areas },
      ],
    })
      // The real guard is swept against the real RBAC engine in
      // `admin-routes.e2e.test.ts`; here it would need a seeded role to say
      // nothing this file is about.
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { id: ACTOR };
      next();
    });
    app.useGlobalPipes(createValidationPipe());
    app.useGlobalFilters(new AllExceptionsFilter());
    app.setGlobalPrefix('/api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
    server = app.getHttpServer() as Parameters<typeof request>[0];
  });

  afterAll(async () => {
    await app.close();
  });

  describe('/admin/geo-rules', () => {
    it('lists every answer', async () => {
      const response = await request(server).get('/api/v1/admin/geo-rules').expect(200);
      expect(response.body).toHaveLength(1);
    });

    it('narrows the list by feature key', async () => {
      await request(server).get('/api/v1/admin/geo-rules?featureKey=event.create.date').expect(200);
    });

    it('refuses an uncatalogued feature key in the filter', async () => {
      await request(server).get('/api/v1/admin/geo-rules?featureKey=event.telepathy').expect(400);
    });

    it('upserts, because (feature_key, location_id) has exactly one answer', async () => {
      state.upsertError = undefined;
      const response = await request(server)
        .put('/api/v1/admin/geo-rules')
        .send({ featureKey: 'event.create.date', locationId: LOCATION, allowed: false })
        .expect(200);

      expect(response.body).toMatchObject({ allowed: false });
    });

    it('refuses an uncatalogued feature key in the body', async () => {
      await request(server)
        .put('/api/v1/admin/geo-rules')
        .send({ featureKey: 'event.telepathy', locationId: LOCATION, allowed: true })
        .expect(400);
    });

    it('refuses an unknown field, so a typo is not silently dropped', async () => {
      await request(server)
        .put('/api/v1/admin/geo-rules')
        .send({ featureKey: 'event.create.date', locationId: LOCATION, allowd: true })
        .expect(400);
    });

    it('answers 422 for a rule naming a location that does not exist', async () => {
      // The *rule* is what was requested; it is the payload that is wrong.
      state.upsertError = new GeoRuleLocationNotFoundError(MISSING);
      await request(server)
        .put('/api/v1/admin/geo-rules')
        .send({ featureKey: 'event.create.date', locationId: MISSING, allowed: true })
        .expect(422);
      state.upsertError = undefined;
    });

    it('removes an answer with no content', async () => {
      await request(server).delete(`/api/v1/admin/geo-rules/${RULE.id}`).expect(204);
    });

    it('answers 404 for a rule that does not exist', async () => {
      await request(server).delete(`/api/v1/admin/geo-rules/${MISSING}`).expect(404);
    });
  });

  describe('/admin/service-areas', () => {
    it('lists one owner’s areas', async () => {
      const response = await request(server)
        .get(`/api/v1/admin/service-areas?ownerType=business&ownerId=${OWNER}`)
        .expect(200);
      expect(response.body).toHaveLength(1);
    });

    it('requires both halves of the owner', async () => {
      await request(server).get('/api/v1/admin/service-areas?ownerType=business').expect(400);
    });

    it('reads one area, and 404s for one that does not exist', async () => {
      await request(server).get(`/api/v1/admin/service-areas/${AREA}`).expect(200);
      await request(server).get(`/api/v1/admin/service-areas/${MISSING}`).expect(404);
    });

    it('creates each of the three shapes', async () => {
      state.areaError = undefined;

      await request(server)
        .post('/api/v1/admin/service-areas')
        .send({ ownerType: 'business', ownerId: OWNER, locationId: LOCATION })
        .expect(201);

      await request(server)
        .post('/api/v1/admin/service-areas')
        .send({
          ownerType: 'business',
          ownerId: OWNER,
          center: { latitude: 40.75, longitude: -73.97 },
          radiusM: 30_000,
        })
        .expect(201);

      await request(server)
        .post('/api/v1/admin/service-areas')
        .send({
          ownerType: 'business',
          ownerId: OWNER,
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
        .expect(201);
    });

    it('refuses two shapes at once through the shared schema', async () => {
      const response = await request(server)
        .post('/api/v1/admin/service-areas')
        .send({
          ownerType: 'business',
          ownerId: OWNER,
          locationId: LOCATION,
          center: { latitude: 1, longitude: 2 },
          radiusM: 100,
        })
        .expect(400);

      expect(response.body.fieldErrors?.[0]?.path).toBe('locationId');
    });

    it('refuses no shape at all', async () => {
      await request(server)
        .post('/api/v1/admin/service-areas')
        .send({ ownerType: 'business', ownerId: OWNER })
        .expect(400);
    });

    it('answers 422 for a boundary above the configured cap', async () => {
      state.areaError = new BoundaryTooLargeError(500_000, 250_000);
      await request(server)
        .post('/api/v1/admin/service-areas')
        .send({ ownerType: 'business', ownerId: OWNER, locationId: LOCATION })
        .expect(422);
      state.areaError = undefined;
    });

    it('replaces and removes', async () => {
      await request(server)
        .put(`/api/v1/admin/service-areas/${AREA}`)
        .send({ ownerType: 'business', ownerId: OWNER, locationId: LOCATION })
        .expect(200);

      await request(server).delete(`/api/v1/admin/service-areas/${AREA}`).expect(204);
      await request(server).delete(`/api/v1/admin/service-areas/${MISSING}`).expect(404);
    });

    it('404s a replace of an area that does not exist', async () => {
      await request(server)
        .put(`/api/v1/admin/service-areas/${MISSING}`)
        .send({ ownerType: 'business', ownerId: OWNER, locationId: LOCATION })
        .expect(404);
    });
  });
});
