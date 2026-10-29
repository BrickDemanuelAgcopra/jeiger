/**
 * The shipped router, as metadata (`PLAN-2`, `CFG-2`, `AUTH-7`; PDD §6, §18).
 *
 * Two gate tests walk every route Nest instantiated rather than a list somebody
 * maintains by hand — `admin-routes.e2e.test.ts` (the Read-only Auditor cannot
 * reach a mutating route) and `requires-sweep.e2e.test.ts` (every mutating
 * endpoint declares a capability). They asked the same question of the same
 * object graph in two copies of the same forty lines, so the walk lives here.
 *
 * It reads decorator metadata off the controller prototypes, which is the only
 * place the answer exists: Nest's `RouterExplorer` builds Express layers and
 * throws the metadata away, and the OpenAPI document records what a decorator
 * *documented*, not which guard it attached. A sweep over the document would
 * pass for a route that wrote `@ApiForbiddenResponse()` by hand.
 */

import type { INestApplication } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import type { FeatureKey } from '@jeiger/contracts';
import type { PermissionKey } from '@jeiger/contracts';

import { IS_PUBLIC_KEY } from '../../src/common/decorators/public.decorator.js';
import {
  ADMIN_ONLY_KEY,
  PERMISSIONS_KEY,
  PERMISSION_SCOPE_KEY,
} from '../../src/modules/config/rbac/roles.guard.js';
import {
  REQUIRES_KEY,
  type RequiresSelector,
} from '../../src/modules/entitlement/can/requires.guard.js';

/**
 * Nest's `RequestMethod` enum, in order. Exported because both callers label
 * failures with it, and a number alone in a failure message is a lookup.
 */
export const METHOD_NAMES = [
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'ALL',
  'OPTIONS',
  'HEAD',
  'SEARCH',
] as const;

/**
 * The methods that do not change anything.
 *
 * `ALL` is deliberately absent: a route that answers every verb answers POST,
 * so it is treated as mutating. No route in this application declares it, and
 * the day one does, it should have to argue for itself.
 */
export const READ_METHODS: ReadonlySet<number> = new Set([
  0 /* GET */, 6 /* OPTIONS */, 7 /* HEAD */,
]);

/** One route, as the sweep sees it. */
export interface SweptRoute {
  readonly controller: string;
  readonly handler: string;
  /** Controller path joined to handler path, with Nest's `:param` syntax intact. */
  readonly path: string;
  /** `0` is GET in Nest's `RequestMethod` enum; see `READ_METHODS`. */
  readonly method: number;
  readonly isPublic: boolean;
  readonly adminOnly: boolean;
  readonly permissions: readonly PermissionKey[];
  readonly scopeParam: string | undefined;
  /**
   * What `@Requires()` attached: one feature key, a selector naming several, or
   * `undefined` for a route that declared none.
   */
  readonly requires: FeatureKey | RequiresSelector | undefined;
  /**
   * The factories behind this handler's **custom** parameter decorators
   * (`createParamDecorator`), in no particular order.
   *
   * `@Body()`, `@Param()` and the rest are built in and are not here; what is
   * here is `@CurrentUser()` and anything like it. Identity is the only
   * reliable way to recognise one — see `public-routes.e2e.test.ts`.
   */
  readonly paramFactories: readonly unknown[];
  /**
   * Every guard class attached by `@UseGuards()`, controller first, then the
   * handler's in the order Nest runs them. The plan-holder sweep reads the
   * subject guards from it (ADR-176).
   */
  readonly guards: readonly unknown[];
}

/** Every feature key a route may resolve to, in declaration order. */
export const requiredKeys = (route: SweptRoute): readonly FeatureKey[] => {
  if (route.requires === undefined) return [];
  return typeof route.requires === 'string' ? [route.requires] : route.requires.anyOf;
};

/** `POST /foo/:id (FooController.create)` — enough to find it without grepping twice. */
export const label = (route: SweptRoute): string =>
  `${METHOD_NAMES[route.method] ?? String(route.method)} ${route.path} (${route.controller}.${route.handler})`;

/**
 * Read metadata from the handler first and the controller second.
 *
 * That is the same precedence `Reflector.getAllAndOverride` applies, and it is
 * what the guards do at runtime — so a sweep using anything else would be
 * asserting on a different rule from the one enforced.
 */
const fromHandlerOrController = <T>(
  key: string,
  handler: object,
  controller: object,
): T | undefined =>
  (Reflect.getMetadata(key, handler) as T | undefined) ??
  (Reflect.getMetadata(key, controller) as T | undefined);

/**
 * Walk every controller in the running application and return one entry per
 * route handler.
 *
 * `app` must be a *created* application (`createApp()`), not a compiled testing
 * module: controllers are instantiated during `init`, and an uninitialised
 * container yields no instances — which would make every assertion below pass
 * against nothing.
 */
export const sweepRoutes = (app: INestApplication): SweptRoute[] => {
  const routes: SweptRoute[] = [];

  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const instance = wrapper.instance as object | undefined;
      if (instance === undefined || instance === null) continue;

      const controller = wrapper.metatype as (new (...args: never[]) => unknown) | undefined;
      if (controller === undefined) continue;

      const prototype = Object.getPrototypeOf(instance) as object;
      const controllerPath = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');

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
          isPublic: fromHandlerOrController<boolean>(IS_PUBLIC_KEY, handler, controller) === true,
          adminOnly: fromHandlerOrController<boolean>(ADMIN_ONLY_KEY, handler, controller) === true,
          permissions:
            fromHandlerOrController<PermissionKey[]>(PERMISSIONS_KEY, handler, controller) ?? [],
          scopeParam: Reflect.getMetadata(PERMISSION_SCOPE_KEY, handler) as string | undefined,
          requires: fromHandlerOrController<FeatureKey | RequiresSelector>(
            REQUIRES_KEY,
            handler,
            controller,
          ),
          paramFactories: customParamFactories(controller, name),
          guards: [
            ...((Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[] | undefined) ?? []),
            ...((Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[] | undefined) ?? []),
          ],
        });
      }
    }
  }

  return routes;
};

/**
 * The custom parameter decorators on one handler, as their factories.
 *
 * Nest keys route-args metadata on the **controller class** and the method
 * name, and `assignCustomParameterMetadata` puts the factory on each custom
 * entry — a built-in `@Body()` or `@Param()` has no `factory`, which is how
 * the two are told apart.
 */
function customParamFactories(controller: object, handler: string): readonly unknown[] {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, handler) as
    Record<string, { readonly factory?: unknown }> | undefined;
  if (args === undefined) return [];
  return Object.values(args)
    .map((entry) => entry.factory)
    .filter((factory) => factory !== undefined);
}
