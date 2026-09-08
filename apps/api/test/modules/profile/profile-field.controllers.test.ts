/**
 * `/profile-fields` and `/admin/profile-fields`, through a real Nest router
 * (`PROF-3`).
 *
 * Three things here are decisions rather than plumbing:
 *
 * 1. **The consumer route reads the country from `request.geo`**, which
 *    `GeoContextMiddleware` writes — never from a query parameter. A caller who
 *    could name their own country could ask for the field set of a jurisdiction
 *    that offers more, which is what a region rule exists to stop.
 * 2. **There is no `POST` and no `DELETE` on the console.** `key` and `type`
 *    fix what a stored answer means, so adding a field is a catalogue entry and
 *    a review — the arrangement `/admin/config` and the template console have.
 * 3. **`key` and `type` are refused on a patch**, by the shared schema, so a
 *    payload that would reinterpret every answer already given is a 400 rather
 *    than a silently ignored key.
 */

import { Test } from '@nestjs/testing';
import { VersioningType, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AllExceptionsFilter } from '../../../src/common/filters/all-exceptions.filter.js';
import { createValidationPipe } from '../../../src/common/pipes/validation.pipe.js';
import { RolesGuard } from '../../../src/modules/config/rbac/roles.guard.js';
import { AdminProfileFieldsController } from '../../../src/modules/profile/fields/admin-profile-fields.controller.js';
import { ProfileFieldsController } from '../../../src/modules/profile/fields/profile-fields.controller.js';
import {
  ProfileFieldNotFoundError,
  ProfileFieldService,
} from '../../../src/modules/profile/fields/profile-field.service.js';

const ACTOR = '66666666-6666-4666-8666-0000000000aa';
const FIELD = '66666666-6666-4666-8666-000000000001';
const MISSING = '66666666-6666-4666-8666-000000000002';
const AT = '2026-09-08T00:00:00.000Z';

const FIELD_ROW = {
  id: FIELD,
  key: 'opening_moves',
  type: 'opening_moves' as const,
  label: 'Opening Moves',
  section: 'expression',
  required: false,
  filterable: false,
  premium: false,
  recSignal: false,
  visibilityDefault: 'public' as const,
  maxSelections: 3,
  unit: null,
  options: { source: 'catalog' as const, catalog: 'opening_moves' as const },
  regionRules: { hiddenIn: [], visibleOnlyIn: [], requiredIn: ['CA'] },
  position: 0,
  status: 'active' as const,
  createdAt: AT,
  updatedAt: AT,
};

/** What the consumer route passed down — the point of the first assertion. */
const countries: (string | undefined)[] = [];

const fields = {
  async list() {
    return [FIELD_ROW];
  },
  async get(id: string) {
    if (id === MISSING) throw new ProfileFieldNotFoundError(id);
    return FIELD_ROW;
  },
  async forCountry(country: string | undefined) {
    countries.push(country);
    return [{ ...FIELD_ROW, visible: true, required: country === 'CA' }];
  },
  async update(id: string) {
    if (id === MISSING) throw new ProfileFieldNotFoundError(id);
    return { ...FIELD_ROW, premium: true };
  },
} as unknown as ProfileFieldService;

describe('the profile field catalogue surfaces', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  /** Set per test; the middleware below writes it as `request.geo`. */
  let geoCountry: string | undefined;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProfileFieldsController, AdminProfileFieldsController],
      providers: [{ provide: ProfileFieldService, useValue: fields }],
    })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.use(
      (req: { user?: unknown; geo?: { country?: string } }, _res: unknown, next: () => void) => {
        req.user = { id: ACTOR };
        // Exactly what `GeoContextMiddleware` does, and the only source the
        // route reads.
        if (geoCountry !== undefined) req.geo = { country: geoCountry };
        next();
      },
    );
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

  beforeEach(() => {
    countries.length = 0;
    geoCountry = undefined;
  });

  describe('/profile-fields', () => {
    it('reads the country the server established, and nothing else', async () => {
      geoCountry = 'CA';
      const response = await request(server).get('/api/v1/profile-fields').expect(200);

      expect(countries).toEqual(['CA']);
      expect(response.body).toMatchObject([{ key: 'opening_moves', required: true }]);
    });

    it('ignores a country the caller tries to name', async () => {
      // Property 1. A query parameter would let anyone ask for the field set of
      // a jurisdiction that offers more.
      geoCountry = 'DE';
      await request(server).get('/api/v1/profile-fields?country=CA').expect(200);

      expect(countries).toEqual(['DE']);
    });

    it('answers for a caller with no country at all', async () => {
      await request(server).get('/api/v1/profile-fields').expect(200);
      expect(countries).toEqual([undefined]);
    });
  });

  describe('/admin/profile-fields', () => {
    it('lists the catalogue and serves one field', async () => {
      const listed = await request(server).get('/api/v1/admin/profile-fields').expect(200);
      expect(listed.body).toMatchObject([{ key: 'opening_moves', maxSelections: 3 }]);

      await request(server).get(`/api/v1/admin/profile-fields/${FIELD}`).expect(200);
      await request(server).get(`/api/v1/admin/profile-fields/${MISSING}`).expect(404);
    });

    it('edits everything PROF-3 lists', async () => {
      const response = await request(server)
        .patch(`/api/v1/admin/profile-fields/${FIELD}`)
        .send({
          premium: true,
          filterable: false,
          visibilityDefault: 'matches',
          regionRules: { hiddenIn: ['FR'], visibleOnlyIn: [], requiredIn: [] },
        })
        .expect(200);

      expect(response.body).toMatchObject({ premium: true });
      await request(server)
        .patch(`/api/v1/admin/profile-fields/${MISSING}`)
        .send({ premium: true })
        .expect(404);
    });

    it('refuses a patch that would change the key or the type', async () => {
      // Property 3: a stored `value_json` is shaped by the type.
      await request(server)
        .patch(`/api/v1/admin/profile-fields/${FIELD}`)
        .send({ type: 'text' })
        .expect(400);
      await request(server)
        .patch(`/api/v1/admin/profile-fields/${FIELD}`)
        .send({ key: 'moves' })
        .expect(400);
    });

    it('refuses a region rule set that contradicts itself', async () => {
      await request(server)
        .patch(`/api/v1/admin/profile-fields/${FIELD}`)
        .send({ regionRules: { hiddenIn: ['US'], visibleOnlyIn: ['US'], requiredIn: [] } })
        .expect(400);
    });

    it('offers no way to create or delete a field', async () => {
      // Property 2. Adding one is a catalogue entry and a review.
      await request(server)
        .post('/api/v1/admin/profile-fields')
        .send({ key: 'nickname', type: 'text', label: 'Nickname', section: 'basics' })
        .expect(404);
      await request(server).delete(`/api/v1/admin/profile-fields/${FIELD}`).expect(404);
    });
  });
});
