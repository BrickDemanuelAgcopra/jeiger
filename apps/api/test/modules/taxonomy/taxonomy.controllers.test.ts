/**
 * Every taxonomy route, through a real Nest router (`TAX-1`..`TAX-4`).
 *
 * The services are faked; what is under test is the layer above them, and
 * three things there are decisions rather than plumbing:
 *
 * 1. **The status code of each refusal.** A rule naming a category that does
 *    not exist is a **422** — the rule is what was requested and the payload is
 *    what is wrong — while a duplicate slug is a **409** and a merge nobody can
 *    make is a 422. A console that only saw "400" could not tell them apart.
 * 2. **The consumer surface never serves a disabled row.** `/taxonomy/*` asks
 *    for `status: 'active'` and `/admin/*` does not, which is the difference
 *    between "hidden everywhere" and "re-enablable".
 * 3. **The shared zod schema runs at the boundary**, so a payload stating both
 *    a kind and a parent is a 400 with field errors rather than a trigger
 *    violation at the database.
 *
 * `RolesGuard` is overridden here for the reason `admin-geo.controller.test.ts`
 * states: the real guard is swept against the real RBAC engine in
 * `admin-routes.e2e.test.ts`, and here it would need a seeded role to say
 * nothing this file is about.
 */

import { Test } from '@nestjs/testing';
import { VersioningType, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AllExceptionsFilter } from '../../../src/common/filters/all-exceptions.filter.js';
import { createValidationPipe } from '../../../src/common/pipes/validation.pipe.js';
import { RolesGuard } from '../../../src/modules/config/rbac/roles.guard.js';
import {
  AdminAttributeItemsController,
  AdminAttributeOptionsController,
  AdminAttributesController,
} from '../../../src/modules/taxonomy/attributes/admin-attributes.controller.js';
import {
  AttributeFilterMismatchError,
  AttributeKeyTakenError,
  AttributeNotFoundError,
  AttributeService,
} from '../../../src/modules/taxonomy/attributes/attribute.service.js';
import { AdminCatalogsController } from '../../../src/modules/taxonomy/catalogs/admin-catalogs.controller.js';
import {
  CatalogItemKeyTakenError,
  CatalogItemNotFoundError,
  CatalogService,
} from '../../../src/modules/taxonomy/catalogs/catalog.service.js';
import { AdminCategoriesController } from '../../../src/modules/taxonomy/categories/admin-categories.controller.js';
import {
  CategoryHasChildrenError,
  CategoryNotFoundError,
  CategoryParentNotFoundError,
  CategoryService,
  CategorySlugTakenError,
} from '../../../src/modules/taxonomy/categories/category.service.js';
import { AdminCategoryEligibilityController } from '../../../src/modules/taxonomy/eligibility/admin-category-eligibility.controller.js';
import {
  CategoryEligibilityNotFoundError,
  CategoryEligibilityService,
  EligibilityCategoryNotFoundError,
} from '../../../src/modules/taxonomy/eligibility/category-eligibility.service.js';
import { TaxonomyController } from '../../../src/modules/taxonomy/taxonomy.controller.js';
import { VenueTypeService } from '../../../src/modules/taxonomy/venue-types/venue-type.service.js';
import { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { AdminTopicsController } from '../../../src/modules/taxonomy/topics/admin-topics.controller.js';
import {
  TopicMergeRefusedError,
  TopicNotFoundError,
  TopicService,
  TopicSlugTakenError,
} from '../../../src/modules/taxonomy/topics/topic.service.js';

const ACTOR = '66666666-6666-4666-8666-0000000000aa';
const CATEGORY = '66666666-6666-4666-8666-000000000001';
const MISSING = '66666666-6666-4666-8666-000000000002';
const GROUP = '66666666-6666-4666-8666-000000000003';
const ATTRIBUTE = '66666666-6666-4666-8666-000000000004';
const OPTION = '66666666-6666-4666-8666-000000000005';
const TOPIC = '66666666-6666-4666-8666-000000000006';
const ITEM = '66666666-6666-4666-8666-000000000007';

const AT = '2026-09-08T00:00:00.000Z';

const CATEGORY_ROW = {
  id: CATEGORY,
  kind: 'business' as const,
  parentId: null,
  name: 'Food',
  slug: 'food',
  icon: null,
  imageUrl: null,
  synonyms: [],
  seo: {},
  status: 'active' as const,
  position: 0,
  createdAt: AT,
  updatedAt: AT,
};

const TOPIC_ROW = {
  id: TOPIC,
  name: 'Live music',
  slug: 'live-music',
  description: null,
  status: 'active' as const,
  mergedIntoId: null,
  createdAt: AT,
  updatedAt: AT,
};

const GROUP_ROW = {
  id: GROUP,
  key: 'amenities',
  label: 'Amenities',
  description: null,
  position: 0,
  status: 'active' as const,
  createdAt: AT,
  updatedAt: AT,
};

const ATTRIBUTE_ROW = {
  id: ATTRIBUTE,
  groupId: GROUP,
  key: 'wifi',
  label: 'Wi-Fi',
  type: 'boolean' as const,
  filterMapping: null,
  position: 0,
  status: 'active' as const,
  createdAt: AT,
  updatedAt: AT,
};

const OPTION_ROW = {
  id: OPTION,
  attributeId: ATTRIBUTE,
  key: 'free',
  label: 'Free',
  position: 0,
  status: 'active' as const,
  createdAt: AT,
  updatedAt: AT,
};

const RULE_ROW = {
  id: '77777777-7777-4777-8777-000000000001',
  categoryId: CATEGORY,
  featureKey: 'reservations' as const,
  enabled: true,
  note: null,
  updatedBy: ACTOR,
  updatedAt: AT,
};

const ITEM_ROW = {
  id: ITEM,
  catalog: 'interests' as const,
  key: 'hiking',
  locale: 'en',
  label: 'Hiking',
  description: null,
  position: 0,
  status: 'active' as const,
  metadata: {},
  updatedBy: ACTOR,
  createdAt: AT,
  updatedAt: AT,
};

/** What a service should throw on its next call, per test. */
const state = {
  createError: undefined as Error | undefined,
  mergeError: undefined as Error | undefined,
  attributeError: undefined as Error | undefined,
  catalogError: undefined as Error | undefined,
  eligibilityError: undefined as Error | undefined,
};

/** What the fakes were asked, so a test can assert the filter the route applied. */
const calls: { name: string; argument: unknown }[] = [];

const categories = {
  async list(filter: unknown) {
    calls.push({ name: 'categories.list', argument: filter });
    return [CATEGORY_ROW];
  },
  async tree(filter: unknown) {
    calls.push({ name: 'categories.tree', argument: filter });
    return [{ ...CATEGORY_ROW, children: [] }];
  },
  async get(id: string) {
    if (id === MISSING) throw new CategoryNotFoundError(id);
    return CATEGORY_ROW;
  },
  async create() {
    if (state.createError !== undefined) throw state.createError;
    return CATEGORY_ROW;
  },
  async update(id: string) {
    if (id === MISSING) throw new CategoryNotFoundError(id);
    if (state.createError !== undefined) throw state.createError;
    return CATEGORY_ROW;
  },
  async remove(id: string) {
    if (id === MISSING) throw new CategoryNotFoundError(id);
    if (state.createError !== undefined) throw state.createError;
  },
  async setAttributeGroups(id: string, groupIds: readonly string[]) {
    if (id === MISSING) throw new CategoryNotFoundError(id);
    return [...groupIds];
  },
  async attributeGroupIds() {
    return [GROUP];
  },
  async attributeScope() {
    return { categoryPath: [CATEGORY], groupIds: [GROUP], attributeLinks: [] };
  },
} as unknown as CategoryService;

const topics = {
  async list(includeMerged: boolean) {
    calls.push({ name: 'topics.list', argument: includeMerged });
    return [TOPIC_ROW];
  },
  async get(id: string) {
    if (id === MISSING) throw new TopicNotFoundError(id);
    return TOPIC_ROW;
  },
  async create() {
    if (state.createError !== undefined) throw state.createError;
    return TOPIC_ROW;
  },
  async update(id: string) {
    if (id === MISSING) throw new TopicNotFoundError(id);
    return TOPIC_ROW;
  },
  async merge() {
    if (state.mergeError !== undefined) throw state.mergeError;
    return { source: TOPIC_ROW, target: TOPIC_ROW, reassigned: 2, deduplicated: 1 };
  },
  async trending() {
    return [{ topic: TOPIC_ROW, assignments: 4 }];
  },
} as unknown as TopicService;

const attributes = {
  async tree(options: unknown) {
    calls.push({ name: 'attributes.tree', argument: options });
    return [{ ...GROUP_ROW, attributes: [] }];
  },
  async createGroup() {
    if (state.attributeError !== undefined) throw state.attributeError;
    return GROUP_ROW;
  },
  async updateGroup() {
    if (state.attributeError !== undefined) throw state.attributeError;
    return GROUP_ROW;
  },
  async removeGroup(id: string) {
    if (id === MISSING) throw new AttributeNotFoundError(id);
  },
  async createAttribute() {
    if (state.attributeError !== undefined) throw state.attributeError;
    return ATTRIBUTE_ROW;
  },
  async updateAttribute() {
    if (state.attributeError !== undefined) throw state.attributeError;
    return ATTRIBUTE_ROW;
  },
  async removeAttribute(id: string) {
    if (id === MISSING) throw new AttributeNotFoundError(id);
  },
  async createOption() {
    if (state.attributeError !== undefined) throw state.attributeError;
    return OPTION_ROW;
  },
  async updateOption() {
    if (state.attributeError !== undefined) throw state.attributeError;
    return OPTION_ROW;
  },
  async removeOption(id: string) {
    if (id === MISSING) throw new AttributeNotFoundError(id);
  },
} as unknown as AttributeService;

const eligibility = {
  async list(featureKey: unknown) {
    calls.push({ name: 'eligibility.list', argument: featureKey });
    return [RULE_ROW];
  },
  async upsert() {
    if (state.eligibilityError !== undefined) throw state.eligibilityError;
    return RULE_ROW;
  },
  async remove(id: string) {
    if (id === MISSING) throw new CategoryEligibilityNotFoundError(id);
  },
} as unknown as CategoryEligibilityService;

const catalogs = {
  async items(catalog: unknown, locale: unknown) {
    calls.push({ name: 'catalogs.items', argument: { catalog, locale } });
    return [ITEM_ROW];
  },
  async list(catalog: unknown, status: unknown) {
    calls.push({ name: 'catalogs.list', argument: { catalog, status } });
    return [ITEM_ROW];
  },
  async create() {
    if (state.catalogError !== undefined) throw state.catalogError;
    return ITEM_ROW;
  },
  async update(id: string) {
    if (id === MISSING) throw new CatalogItemNotFoundError(id);
    return ITEM_ROW;
  },
  async remove(id: string) {
    if (id === MISSING) throw new CatalogItemNotFoundError(id);
  },
} as unknown as CatalogService;

describe('the taxonomy surfaces', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        TaxonomyController,
        AdminCategoriesController,
        AdminTopicsController,
        AdminAttributesController,
        AdminAttributeItemsController,
        AdminAttributeOptionsController,
        AdminCategoryEligibilityController,
        AdminCatalogsController,
      ],
      providers: [
        { provide: CategoryService, useValue: categories },
        { provide: TopicService, useValue: topics },
        { provide: AttributeService, useValue: attributes },
        { provide: CategoryEligibilityService, useValue: eligibility },
        { provide: CatalogService, useValue: catalogs },
        // TASK-240: `GET /taxonomy/venue-types` is on the same controller.
        { provide: VenueTypeService, useValue: { listActive: async () => [] } },
        // TASK-271: `GET /taxonomy/category-limit` reads the listing's cap.
        {
          provide: ConfigStore,
          useValue: {
            get: async (key: string) => (key === 'catalog.max_categories_per_business' ? 3 : 0),
          },
        },
      ],
    })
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

  beforeEach(() => {
    state.createError = undefined;
    state.mergeError = undefined;
    state.attributeError = undefined;
    state.catalogError = undefined;
    state.eligibilityError = undefined;
    calls.length = 0;
  });

  describe('the consumer surface', () => {
    it('serves the category cap a listing is held to, signed out (TASK-271)', async () => {
      const response = await request(server).get('/api/v1/taxonomy/category-limit').expect(200);
      expect(response.body).toEqual({ maxPerBusiness: 3 });
    });

    it('asks for active rows only, unlike the console', async () => {
      // Property 2. `disabled` means hidden from every consumer surface.
      await request(server).get('/api/v1/taxonomy/categories?kind=business').expect(200);
      expect(calls.at(0)?.argument).toMatchObject({ kind: 'business', status: 'active' });
    });

    it('nests the tree when asked', async () => {
      const response = await request(server)
        .get('/api/v1/taxonomy/categories?tree=true')
        .expect(200);
      expect(response.body).toMatchObject([{ children: [] }]);
      expect(calls.at(0)?.name).toBe('categories.tree');
    });

    it('hides a disabled category behind a 404 rather than serving it', async () => {
      const response = await request(server)
        .get(`/api/v1/taxonomy/categories/${MISSING}`)
        .expect(404);
      expect(response.body).toMatchObject({ code: 'not_found' });
    });

    it('serves one category, the topics, the trending list and the attribute tree', async () => {
      await request(server).get(`/api/v1/taxonomy/categories/${CATEGORY}`).expect(200);
      await request(server).get('/api/v1/taxonomy/topics').expect(200);

      const trending = await request(server).get('/api/v1/taxonomy/topics/trending').expect(200);
      expect(trending.body).toMatchObject([{ assignments: 4 }]);

      await request(server).get(`/api/v1/taxonomy/attributes?categoryId=${CATEGORY}`).expect(200);
      expect(calls.at(-1)?.argument).toMatchObject({
        scope: { categoryPath: [CATEGORY], groupIds: [GROUP] },
        status: 'active',
      });
    });

    it('serves a catalogue and passes the locale through', async () => {
      await request(server).get('/api/v1/taxonomy/catalogs/interests?locale=de').expect(200);
      expect(calls.at(0)?.argument).toEqual({ catalog: 'interests', locale: 'de' });
    });

    it('refuses a catalogue that is not one of the nine', async () => {
      await request(server).get('/api/v1/taxonomy/catalogs/hobbies').expect(400);
    });
  });

  describe('/admin/categories', () => {
    it('creates, updates and lists', async () => {
      await request(server)
        .post('/api/v1/admin/categories')
        .send({ kind: 'business', name: 'Food', slug: 'food' })
        .expect(201);
      await request(server)
        .patch(`/api/v1/admin/categories/${CATEGORY}`)
        .send({ name: 'Food & Drink' })
        .expect(200);
      await request(server).get(`/api/v1/admin/categories/${CATEGORY}`).expect(200);

      // Unfiltered by status: a console has to see the disabled rows.
      await request(server).get('/api/v1/admin/categories').expect(200);
      expect(calls.at(-1)?.argument).toMatchObject({ status: undefined });
    });

    it('refuses a payload stating both a kind and a parent, with field errors', async () => {
      // Property 3: the shared zod schema, at the boundary.
      const response = await request(server)
        .post('/api/v1/admin/categories')
        .send({ kind: 'business', parentId: CATEGORY, name: 'Cafés', slug: 'cafes' })
        .expect(400);
      expect(response.body).toMatchObject({ code: 'validation_failed' });
    });

    it('answers 409 for a taken slug and 422 for a missing parent', async () => {
      state.createError = new CategorySlugTakenError('food');
      await request(server)
        .post('/api/v1/admin/categories')
        .send({ kind: 'business', name: 'Food', slug: 'food' })
        .expect(409);

      state.createError = new CategoryParentNotFoundError(MISSING);
      await request(server)
        .post('/api/v1/admin/categories')
        .send({ parentId: MISSING, name: 'Cafés', slug: 'cafes' })
        .expect(422);
    });

    it('answers 409 when a category still has children, and 204 when it does not', async () => {
      state.createError = new CategoryHasChildrenError(CATEGORY);
      await request(server).delete(`/api/v1/admin/categories/${CATEGORY}`).expect(409);

      state.createError = undefined;
      await request(server).delete(`/api/v1/admin/categories/${CATEGORY}`).expect(204);
      await request(server).delete(`/api/v1/admin/categories/${MISSING}`).expect(404);
    });

    it('replaces the attribute-group set', async () => {
      const response = await request(server)
        .put(`/api/v1/admin/categories/${CATEGORY}/attribute-groups`)
        .send({ groupIds: [GROUP] })
        .expect(200);
      expect(response.body).toEqual([GROUP]);

      await request(server)
        .put(`/api/v1/admin/categories/${MISSING}/attribute-groups`)
        .send({ groupIds: [] })
        .expect(404);
    });
  });

  describe('/admin/topics', () => {
    it('lists, creates and updates', async () => {
      await request(server).get('/api/v1/admin/topics?includeMerged=true').expect(200);
      expect(calls.at(0)?.argument).toBe(true);

      await request(server).get(`/api/v1/admin/topics/${TOPIC}`).expect(200);
      await request(server)
        .post('/api/v1/admin/topics')
        .send({ name: 'Live music', slug: 'live-music' })
        .expect(201);
      await request(server)
        .patch(`/api/v1/admin/topics/${TOPIC}`)
        .send({ status: 'disabled' })
        .expect(200);
      await request(server).get(`/api/v1/admin/topics/${MISSING}`).expect(404);
    });

    it('offers no DELETE, because that is the operation that loses references', async () => {
      await request(server).delete(`/api/v1/admin/topics/${TOPIC}`).expect(404);
    });

    it('reports what a merge moved', async () => {
      const response = await request(server)
        .post(`/api/v1/admin/topics/${TOPIC}/merge`)
        .send({ targetId: CATEGORY, reason: 'duplicates' })
        .expect(201);
      expect(response.body).toMatchObject({ reassigned: 2, deduplicated: 1 });
    });

    it('answers 422 for a merge nobody can make and 409 for a taken slug', async () => {
      state.mergeError = new TopicMergeRefusedError('A topic cannot be merged into itself.');
      await request(server)
        .post(`/api/v1/admin/topics/${TOPIC}/merge`)
        .send({ targetId: TOPIC })
        .expect(422);

      state.createError = new TopicSlugTakenError('live-music');
      await request(server)
        .post('/api/v1/admin/topics')
        .send({ name: 'Live music', slug: 'live-music' })
        .expect(409);
    });
  });

  describe('/admin/attribute-groups and its two siblings', () => {
    it('serves the tree, and creates at all three levels', async () => {
      await request(server).get('/api/v1/admin/attribute-groups').expect(200);
      await request(server)
        .post('/api/v1/admin/attribute-groups')
        .send({ key: 'amenities', label: 'Amenities' })
        .expect(201);
      await request(server)
        .patch(`/api/v1/admin/attribute-groups/${GROUP}`)
        .send({ label: 'Amenities & extras' })
        .expect(200);
      await request(server)
        .post(`/api/v1/admin/attribute-groups/${GROUP}/attributes`)
        .send({ key: 'wifi', label: 'Wi-Fi', type: 'boolean' })
        .expect(201);
      await request(server)
        .post(`/api/v1/admin/attributes/${ATTRIBUTE}/options`)
        .send({ key: 'free', label: 'Free' })
        .expect(201);
    });

    it('narrows the tree to one category’s families', async () => {
      await request(server)
        .get(`/api/v1/admin/attribute-groups?categoryId=${CATEGORY}`)
        .expect(200);
      expect(calls.at(-1)?.argument).toMatchObject({ scope: { groupIds: [GROUP] } });
    });

    it('answers 422 for a filter the type cannot execute and 409 for a taken key', async () => {
      state.attributeError = new AttributeFilterMismatchError('boolean', 'range');
      await request(server)
        .patch(`/api/v1/admin/attributes/${ATTRIBUTE}`)
        .send({ filterMapping: { field: 'attributes.wifi', kind: 'range', control: 'slider' } })
        .expect(422);

      state.attributeError = new AttributeKeyTakenError('wifi');
      await request(server)
        .post(`/api/v1/admin/attribute-groups/${GROUP}/attributes`)
        .send({ key: 'wifi', label: 'Wi-Fi', type: 'boolean' })
        .expect(409);
    });

    it('deletes at all three levels, and 404s an id that names nothing', async () => {
      await request(server).delete(`/api/v1/admin/attribute-groups/${GROUP}`).expect(204);
      await request(server).delete(`/api/v1/admin/attributes/${ATTRIBUTE}`).expect(204);
      await request(server).delete(`/api/v1/admin/attribute-options/${OPTION}`).expect(204);
      await request(server).delete(`/api/v1/admin/attributes/${MISSING}`).expect(404);
    });

    it('edits one option by its own id', async () => {
      await request(server)
        .patch(`/api/v1/admin/attribute-options/${OPTION}`)
        .send({ label: 'Free parking' })
        .expect(200);
    });
  });

  describe('/admin/category-eligibility', () => {
    it('lists, upserts and removes', async () => {
      await request(server)
        .get('/api/v1/admin/category-eligibility?featureKey=reservations')
        .expect(200);
      expect(calls.at(0)?.argument).toBe('reservations');

      await request(server)
        .put('/api/v1/admin/category-eligibility')
        .send({ categoryId: CATEGORY, featureKey: 'reservations', enabled: true })
        .expect(200);

      await request(server).delete(`/api/v1/admin/category-eligibility/${RULE_ROW.id}`).expect(204);
      await request(server).delete(`/api/v1/admin/category-eligibility/${MISSING}`).expect(404);
    });

    it('answers 422 for a rule naming a category that does not exist', async () => {
      // Property 1: the rule is what was requested; the payload is what is wrong.
      state.eligibilityError = new EligibilityCategoryNotFoundError(MISSING);
      await request(server)
        .put('/api/v1/admin/category-eligibility')
        .send({ categoryId: MISSING, featureKey: 'raq', enabled: true })
        .expect(422);
    });

    it('refuses a capability a category has no opinion on', async () => {
      await request(server)
        .put('/api/v1/admin/category-eligibility')
        .send({ categoryId: CATEGORY, featureKey: 'dating.superswipe', enabled: true })
        .expect(400);
    });
  });

  describe('/admin/catalogs', () => {
    it('lists every locale and state, unlike the consumer route', async () => {
      await request(server)
        .get('/api/v1/admin/catalogs?catalog=interests&status=disabled')
        .expect(200);
      expect(calls.at(0)?.argument).toEqual({ catalog: 'interests', status: 'disabled' });
    });

    it('creates, edits and removes an item', async () => {
      await request(server)
        .post('/api/v1/admin/catalogs')
        .send({ catalog: 'interests', key: 'hiking', locale: 'en', label: 'Hiking' })
        .expect(201);
      await request(server)
        .patch(`/api/v1/admin/catalogs/${ITEM}`)
        .send({ label: 'Hillwalking' })
        .expect(200);
      await request(server).delete(`/api/v1/admin/catalogs/${ITEM}`).expect(204);
      await request(server).delete(`/api/v1/admin/catalogs/${MISSING}`).expect(404);
    });

    it('answers 409 for a key that already exists in that catalogue and locale', async () => {
      state.catalogError = new CatalogItemKeyTakenError('interests', 'hiking', 'en');
      await request(server)
        .post('/api/v1/admin/catalogs')
        .send({ catalog: 'interests', key: 'hiking', locale: 'en', label: 'Hiking' })
        .expect(409);
    });

    it('refuses an attempt to move an item between catalogues', async () => {
      await request(server)
        .patch(`/api/v1/admin/catalogs/${ITEM}`)
        .send({ catalog: 'causes' })
        .expect(400);
    });
  });
});
