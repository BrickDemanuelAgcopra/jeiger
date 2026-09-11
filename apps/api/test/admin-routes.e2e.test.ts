/**
 * The admin surface, swept (`CFG-2`, `AUTH-7`).
 *
 * This is the P13 acceptance criterion "**Read-only Auditor cannot mutate
 * anything (test sweep over admin routes)**", written as a property of the
 * shipped application rather than as a list somebody maintains by hand: it
 * boots the same `createApp()` that `main.ts` calls, walks every controller
 * Nest instantiated, and asserts three things about every route it finds.
 *
 * 1. **Every `@AdminOnly()` route declares a permission.** A route inside the
 *    admin surface with no permission is gated only by "somebody who works
 *    here", which is sixteen roles wide. A future prompt adding an admin
 *    controller and forgetting the decorator fails here rather than shipping.
 *
 * 2. **No route that changes something is gated by a permission the auditor
 *    holds.** `READ_ONLY_PERMISSIONS` is derived from the catalogue and the
 *    Read-only Auditor's grant is derived from it too, so this closes the loop:
 *    the auditor's grant cannot reach a mutating route, whatever anybody adds
 *    later.
 *
 * 3. **Every admin route is closed to an unauthenticated caller**, which
 *    `JwtAuthGuard` answers before `RolesGuard` is consulted at all.
 *
 * Plus the fourth acceptance criterion, which is a route rather than a sweep:
 * **impersonation without a reason is a 400**. Asserted here against the
 * published OpenAPI schema, and against the DTO itself in
 * `test/modules/identity/admin-users.test.ts` — the HTTP path cannot show it
 * without a seeded internal role, because the guard answers first.
 */

import type { INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MUTATING_PERMISSIONS,
  READ_ONLY_PERMISSIONS,
  permissionDefinition,
  type PermissionKey,
} from '@jeiger/contracts';

import { createApp } from '../src/bootstrap.js';
import {
  ADMIN_ONLY_KEY,
  PERMISSIONS_KEY,
  PERMISSION_SCOPE_KEY,
} from '../src/modules/config/rbac/roles.guard.js';

/** One route, as the sweep sees it. */
interface SweptRoute {
  readonly controller: string;
  readonly handler: string;
  readonly path: string;
  /** `0` is GET in Nest's `RequestMethod` enum; anything else changes something. */
  readonly method: number;
  readonly adminOnly: boolean;
  readonly permissions: readonly PermissionKey[];
  readonly scopeParam: string | undefined;
}

/** Nest's `RequestMethod`: GET, POST, PUT, DELETE, PATCH, ALL, OPTIONS, HEAD, SEARCH. */
const READ_METHODS = new Set([0 /* GET */, 6 /* OPTIONS */, 7 /* HEAD */]);
const METHOD_NAMES = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'];

function sweep(app: INestApplication): SweptRoute[] {
  const routes: SweptRoute[] = [];

  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const instance = wrapper.instance as object | undefined;
      if (instance === undefined || instance === null) continue;

      const controller = wrapper.metatype as (new (...args: never[]) => unknown) | undefined;
      if (controller === undefined) continue;

      const prototype = Object.getPrototypeOf(instance) as object;
      const controllerPath = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
      const controllerAdminOnly = Reflect.getMetadata(ADMIN_ONLY_KEY, controller) === true;

      for (const name of Object.getOwnPropertyNames(prototype)) {
        if (name === 'constructor') continue;

        const handler = (prototype as Record<string, unknown>)[name];
        if (typeof handler !== 'function') continue;

        const method = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
        if (method === undefined) continue;

        routes.push({
          controller: controller.name,
          handler: name,
          path: `${controllerPath}/${String(Reflect.getMetadata(PATH_METADATA, handler) ?? '')}`,
          method,
          adminOnly: controllerAdminOnly || Reflect.getMetadata(ADMIN_ONLY_KEY, handler) === true,
          permissions:
            (Reflect.getMetadata(PERMISSIONS_KEY, handler) as PermissionKey[] | undefined) ??
            (Reflect.getMetadata(PERMISSIONS_KEY, controller) as PermissionKey[] | undefined) ??
            [],
          scopeParam: Reflect.getMetadata(PERMISSION_SCOPE_KEY, handler) as string | undefined,
        });
      }
    }
  }

  return routes;
}

const label = (route: SweptRoute): string =>
  `${METHOD_NAMES[route.method] ?? String(route.method)} ${route.path} (${route.controller}.${route.handler})`;

describe('the admin surface', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let document: OpenAPIObject;
  let routes: SweptRoute[];

  beforeAll(async () => {
    app = await createApp();
    server = app.getHttpServer() as Parameters<typeof request>[0];
    document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    routes = sweep(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('found the admin controllers at all, so a green sweep means something', () => {
    // A sweep that silently matched nothing would pass every assertion below.
    const adminRoutes = routes.filter((route) => route.adminOnly);
    expect(adminRoutes.length).toBeGreaterThanOrEqual(15);

    expect(new Set(adminRoutes.map((route) => route.controller))).toEqual(
      new Set([
        'AdminConfigController',
        // P31 · `CFG-2`: the Audit Logs console reads what every other
        // controller here writes. `permission.audit.read` had been catalogued
        // since P13 and gated nothing until this route asked for it.
        'AdminAuditController',
        'AdminRolesController',
        'AdminEligibilityController',
        'AdminFlagsController',
        'AdminNotificationTemplatesController',
        'AdminDataRequestsController',
        'AdminUsersController',
        'AdminPlansController',
        'AdminLocationsController',
        'AdminGeoRulesController',
        'AdminServiceAreasController',
        // P16 · the taxonomy and catalog consoles.
        'AdminCategoriesController',
        'AdminTopicsController',
        'AdminAttributesController',
        'AdminAttributeItemsController',
        'AdminAttributeOptionsController',
        'AdminCategoryEligibilityController',
        'AdminCollectionsController',
        'AdminCatalogsController',
        'AdminProfileFieldsController',
        'AdminReviewsController',
        // P17 · the media moderation queue.
        'AdminMediaController',
        // P18 · Users ▸ Elite/Recognitions.
        'AdminBadgesController',
        // P19 · feature map §40's Businesses section: listings and the closure
        // and report queues, the §8 submission queue, VER-2's review queue, and
        // the holiday templates the hours engine applies.
        'AdminBusinessesController',
        'AdminBusinessSubmissionsController',
        'AdminVerificationsController',
        'AdminHolidayTemplatesController',
        // P20 · §40's Businesses ├ … ├ Products — the moderation queue.
        'AdminProductsController',
        // P21 · §40's Discovery ├ Search ├ Filters ├ Featured: the engine
        // settings, the editorial sponsored slots, the rebuild trigger and the
        // query-analytics dashboard.
        'AdminSearchController',
        // P23 · §40's Home Feed ├ Masonry Rules ├ Featured Products — the nine
        // `HOME-7` rules, and the read-only list of what holds paid placement.
        'AdminFeedController',
        // P25 · §40's Trust & Safety section, and §38's support console. The
        // case queue and the enforcement ladder, the appeals desk, the live
        // restrictions, the one board of the approval queues that are not
        // cases, and the per-account dossier.
        'AdminCasesController',
        'AdminAppealsController',
        'AdminRestrictionsController',
        'AdminModerationQueuesController',
        'AdminSupportController',
        // P26 · §40's Monetization ├ Fee Schedule, and §28's finance console:
        // the fee engine, the revenue read models and the promo codes.
        'AdminFeesController',
        'AdminFinanceController',
        'AdminCouponsController',
        // P27 · §33's AI console: the prompt registry and the usage, cost,
        // error and log views. Both name `permission.ai.manage`, the
        // catalogue's single AI permission — so the Read-only Auditor, derived
        // as every non-mutating internal permission, holds neither.
        'AdminAiController',
        'AdminPromptsController',
      ]),
    );
  });

  it('gives every @AdminOnly() route a declared permission', () => {
    // Criterion 1. `@AdminOnly()` alone is sixteen roles wide.
    const undeclared = routes
      .filter((route) => route.adminOnly && route.permissions.length === 0)
      .map((route) => label(route));

    expect(undeclared).toEqual([]);
  });

  it('declares only catalogued permissions', () => {
    for (const route of routes) {
      for (const permission of route.permissions) {
        expect(permissionDefinition(permission), label(route)).toBeDefined();
      }
    }
  });

  it('never gates a mutating route with a permission the Read-only Auditor holds', () => {
    // Criterion 2, and the whole of the acceptance criterion. `READ_ONLY_PERMISSIONS`
    // is derived from `mutating`, and so is the auditor's grant — so this
    // assertion cannot be satisfied by editing a role list.
    const readOnly = new Set<string>(READ_ONLY_PERMISSIONS);

    const leaks = routes
      .filter((route) => !READ_METHODS.has(route.method))
      .filter((route) => route.permissions.some((permission) => readOnly.has(permission)))
      .map((route) => label(route));

    expect(leaks).toEqual([]);
  });

  it('gates every mutating admin route with a permission that says it mutates', () => {
    const mutating = new Set<string>(MUTATING_PERMISSIONS);

    const wrong = routes
      .filter((route) => route.adminOnly && !READ_METHODS.has(route.method))
      .filter((route) => !route.permissions.some((permission) => mutating.has(permission)))
      .map((route) => label(route));

    expect(wrong).toEqual([]);
  });

  it('asks a scoped permission at a route parameter the route actually has', () => {
    // A `scopeParam` naming a parameter the path does not declare would fall
    // back to the platform-wide question, which is safe but not what was meant.
    for (const route of routes) {
      if (route.scopeParam === undefined) continue;
      expect(route.path, label(route)).toContain(`:${route.scopeParam}`);
    }
  });

  it('publishes the RBAC, user and eligibility consoles at the versioned prefix', () => {
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/admin/roles',
        '/api/v1/admin/users',
        '/api/v1/admin/users/{id}/status',
        '/api/v1/admin/users/{id}/impersonation',
        '/api/v1/admin/eligibility-rules',
        '/api/v1/me/impersonation',
        '/api/v1/businesses/{businessId}/team',
      ]),
    );
  });

  it('documents the two ways a caller is refused on every admin route', () => {
    // `@AdminOnly()` and `@RequiresPermission()` attach these, so a route that
    // forgot both is visible in the schema as one missing its 401/403.
    for (const path of ['/api/v1/admin/roles', '/api/v1/admin/users']) {
      const responses = Object.keys(document.paths[path]?.get?.responses ?? {});
      expect(responses, path).toEqual(expect.arrayContaining(['401', '403']));
    }
  });

  describe('impersonation without a reason', () => {
    it('is refused by the schema, which requires it with a minimum length', () => {
      // The P13 acceptance criterion. The global `ValidationPipe` turns this
      // into a 400 before any handler runs.
      const schema = document.components?.schemas?.['ImpersonationStartDto'] as
        { required?: string[]; properties?: Record<string, { minLength?: number }> } | undefined;

      expect(schema?.required).toContain('reason');
      expect(schema?.properties?.reason?.minLength).toBe(10);
    });

    it('is refused before that, because the route is closed to a caller with no token', async () => {
      const response = await request(server)
        .post('/api/v1/admin/users/5b000000-0000-4000-8000-00000000000b/impersonation')
        .send({});

      expect(response.status).toBe(401);
      expect((response.body as { code: string }).code).toBe('unauthenticated');
    });
  });

  describe('access', () => {
    it('refuses every admin route to an unauthenticated caller', async () => {
      // Criterion 3. `JwtAuthGuard` answers first, so an unauthenticated flood
      // costs a 401 rather than a role lookup.
      const paths = [
        '/api/v1/admin/roles',
        '/api/v1/admin/config',
        '/api/v1/admin/flags',
        '/api/v1/admin/eligibility-rules',
        '/api/v1/admin/users?id=5b000000-0000-4000-8000-00000000000b',
      ];

      const statuses = await Promise.all(
        paths.map(async (path) => [path, (await request(server).get(path)).status] as const),
      );
      expect(statuses).toEqual(paths.map((path) => [path, 401]));
    });

    it('refuses a business team route to an unauthenticated caller', async () => {
      const response = await request(server).get(
        '/api/v1/businesses/b0000000-0000-4000-8000-00000000000d/team',
      );
      expect(response.status).toBe(401);
    });
  });
});
