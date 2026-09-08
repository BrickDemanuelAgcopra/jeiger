/**
 * `RolesGuard` — the real internal gate (`CFG-2`, `AUTH-7`), replacing the P07
 * placeholder.
 *
 * Since P07 every `@AdminOnly()` route has answered 403 to everybody, because
 * `AdminGuard` read `request.user.roles` and nothing filled it in. This guard is
 * what P13 promised: the same decorator, the same controllers, and now a
 * principal carrying real roles from `user_roles`.
 *
 * **Three declarations, one guard.**
 *
 * - `@AdminOnly()` — "somebody who works here". Satisfied by any of the sixteen
 *   internal roles. It is the *coarse* gate and is deliberately not the only
 *   one: it says a route is part of the admin surface, and the permission says
 *   what the route does.
 * - `@Roles('trust_safety', …)` — a named role, satisfied by holding any one of
 *   them (OR). For the rare route whose audience is a role rather than a verb.
 * - `@RequiresPermission('permission.config.edit')` — the permission the route
 *   needs, and **the whole of how the Read-only Auditor is stopped**. Every
 *   mutating admin route names a `mutating` permission, the auditor's grant
 *   contains none of them, and `admin-routes.e2e.test.ts` sweeps the router to
 *   prove both halves.
 *
 * **A permission is always checked at a scope.** The guard calls
 * `RbacService.can(userId, permission, scopeId)` rather than deriving
 * permissions from `principal.roles`, and that is not a performance oversight:
 * the derived answer would be scope-blind, so a Manager of one business would
 * satisfy `permission.business.edit` on another business's route. With no
 * `scopeParam` declared the question is the platform-wide one, which only a
 * `scope_id NULL` grant answers — which is exactly an internal role. With
 * `scopeParam: 'businessId'` the guard reads that route parameter and asks
 * about that subject.
 *
 * **An impersonated session may not reach any of it.** Impersonation exists so
 * support can see what a user sees; letting it also *act* as an administrator
 * would turn "impersonate this account" into a way to launder an admin action
 * into somebody else's name. The subject's own roles are what the principal
 * carries — an impersonated principal never carries the operator's — so this
 * check is belt to that braces, and it is worth having both: the one that
 * matters is the refusal to impersonate an internal-role holder in the first
 * place (`ImpersonationService`).
 *
 * **A refusal names nothing.** Not the missing role, not the missing
 * permission: telling an unauthorised caller which one they lack is a map of
 * the admin surface, and the operator who is *supposed* to have it has a
 * console that already lists their roles.
 *
 * **The verdict is memoised on the request.** A controller marked
 * `@AdminOnly()` whose handler also carries `@RequiresPermission()` attaches
 * this guard twice — once at the class and once at the method — and Nest
 * concatenates the two lists rather than deduplicating them, so `canActivate`
 * runs twice for one request. Both runs read the same merged metadata and reach
 * the same answer, so the second is pure cost: one more Redis round trip on
 * every admin request. The memo is keyed by a symbol on the request object,
 * which lives exactly as long as the request does.
 */

import {
  ForbiddenException,
  Injectable,
  Logger,
  SetMetadata,
  UseGuards,
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiForbiddenResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import {
  SUPER_ADMIN_ROLE,
  hasInternalRole,
  isPermissionKey,
  type PermissionKey,
  type RoleKey,
} from '@jeiger/contracts';

import { RbacService } from './rbac.service.js';

export const ADMIN_ONLY_KEY = 'jeiger:adminOnly';
export const ROLES_KEY = 'jeiger:roles';
export const PERMISSIONS_KEY = 'jeiger:permissions';
export const PERMISSION_SCOPE_KEY = 'jeiger:permissionScope';

export { SUPER_ADMIN_ROLE };

/** Where a scoped permission finds its subject. */
export interface PermissionOptions {
  /**
   * The route parameter holding the business, group or network id.
   *
   * Omit it for a platform-wide permission — which is every admin console —
   * and the guard asks the platform-wide question, satisfiable only by a
   * `scope_id NULL` grant.
   */
  readonly scopeParam?: string;
}

/**
 * Where the memo lives. `Symbol.for` rather than a fresh symbol so two copies of
 * this module — which a test that reloads the graph can produce — agree.
 */
const VERDICT = Symbol.for('jeiger:rolesGuard:allowed');

/** The slice of the request this guard reads. */
interface GuardedRequest {
  user?: {
    id?: string;
    roles?: readonly string[];
    impersonatedBy?: string | null;
  };
  params?: Record<string, string | undefined>;
  [VERDICT]?: boolean;
}

@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger = new Logger(RolesGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly rbac: RbacService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const adminOnly = this.metadata<boolean>(context, ADMIN_ONLY_KEY) === true;
    const roles = this.metadata<readonly RoleKey[]>(context, ROLES_KEY) ?? [];
    const permissions = this.metadata<readonly PermissionKey[]>(context, PERMISSIONS_KEY) ?? [];

    // The guard is attached by the decorators, but a class-level `@AdminOnly()`
    // puts it on every handler of that controller — including any a later
    // prompt adds without a declaration of its own. Nothing declared means
    // nothing to check, and `@AdminOnly()` at the class level is a declaration.
    if (!adminOnly && roles.length === 0 && permissions.length === 0) return true;

    const request = context.switchToHttp().getRequest<GuardedRequest>();

    // The second attachment. See the header: only `true` is memoised, because a
    // refusal throws and never reaches here twice.
    if (request[VERDICT] === true) return true;

    const principal = request.user;

    // `JwtAuthGuard` runs first and has already answered 401 for a request with
    // no token, so reaching here without a principal means a route was marked
    // `@Public()` *and* gated, which is a combination that cannot be satisfied.
    if (principal?.id === undefined) {
      throw new ForbiddenException('Administrator access is required.');
    }

    if (principal.impersonatedBy != null) {
      this.logger.warn(
        `refused a gated route to an impersonated session (operator ${principal.impersonatedBy})`,
      );
      throw new ForbiddenException('Administrator access is required.');
    }

    const held = principal.roles ?? [];

    if (adminOnly && !hasInternalRole(held)) {
      throw new ForbiddenException('Administrator access is required.');
    }

    // OR across named roles: a route open to Trust & Safety *or* Security is
    // open to somebody holding either.
    if (roles.length > 0 && !roles.some((role) => held.includes(role))) {
      throw new ForbiddenException('Administrator access is required.');
    }

    // AND across permissions: a route that declares two needs both. Almost
    // every route declares one, and requiring all of them is the reading that
    // cannot accidentally widen a gate.
    /* oxlint-disable no-await-in-loop -- sequential on purpose. The first
       refusal is the answer, so every check after it would be work thrown away,
       and almost every route declares exactly one permission. */
    for (const permission of permissions) {
      const scopeId = this.scopeIdFor(context, request);
      if (!(await this.rbac.can(principal.id, permission, scopeId))) {
        throw new ForbiddenException('Administrator access is required.');
      }
    }
    /* oxlint-enable no-await-in-loop */

    request[VERDICT] = true;
    return true;
  }

  private metadata<T>(context: ExecutionContext, key: string): T | undefined {
    return this.reflector.getAllAndOverride<T>(key, [context.getHandler(), context.getClass()]);
  }

  /**
   * The subject a scoped permission is about.
   *
   * A declared `scopeParam` whose route parameter is missing yields
   * `undefined`, which asks the *platform-wide* question — so the route falls
   * back to "an internal role may do this" rather than to "anybody may". That
   * is the safe direction for a mistake in a route definition.
   */
  private scopeIdFor(context: ExecutionContext, request: GuardedRequest): string | undefined {
    const scopeParam = this.metadata<string>(context, PERMISSION_SCOPE_KEY);
    if (scopeParam === undefined) return undefined;
    return request.params?.[scopeParam];
  }
}

/** The two failure responses every gated route publishes in its schema. */
const gatedResponses = (): MethodDecorator & ClassDecorator =>
  applyDecorators(
    ApiUnauthorizedResponse({ description: 'No or invalid access token.' }),
    ApiForbiddenResponse({ description: 'The caller may not perform this action.' }),
  );

/**
 * Mark a controller or handler as part of the internal admin surface.
 *
 * Satisfied by any internal role. It is not on its own an authorisation —
 * pair it with `@RequiresPermission()` on each handler, which is what the route
 * sweep asserts.
 */
export const AdminOnly = (): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(ADMIN_ONLY_KEY, true), UseGuards(RolesGuard), gatedResponses());

/** Restrict to named roles. Holding any one of them is enough. */
export const Roles = (...roles: readonly RoleKey[]): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(ROLES_KEY, roles), UseGuards(RolesGuard), gatedResponses());

/**
 * Declare the permission a route needs.
 *
 * The key is checked against the catalogue at decoration time — a typo would
 * otherwise produce a route gated by a permission nobody can hold, which reads
 * as "locked down" and is in fact "unreachable".
 */
export const RequiresPermission = (
  permission: PermissionKey,
  options: PermissionOptions = {},
): MethodDecorator & ClassDecorator => {
  if (!isPermissionKey(permission)) {
    throw new Error(`@RequiresPermission: "${permission}" is not a catalogued permission.`);
  }

  const decorators = [
    SetMetadata(PERMISSIONS_KEY, [permission]),
    UseGuards(RolesGuard),
    gatedResponses(),
  ];
  if (options.scopeParam !== undefined) {
    decorators.push(SetMetadata(PERMISSION_SCOPE_KEY, options.scopeParam));
  }

  return applyDecorators(...decorators);
};
