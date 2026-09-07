/**
 * The Super Admin gate — placeholder until P13 · TASK-013.
 *
 * P13 brings the sixteen internal roles from feature map §38 and a real
 * `RolesGuard`. What is *not* deferred is the posture, for the same reason
 * `JwtAuthGuard` shipped in P04 before there were any tokens: an admin route
 * written now must be closed now, or every controller added in between has to
 * be audited later.
 *
 * It reads `request.user.roles`, which nothing populates until P10 authenticates
 * and P13 attaches roles — so today it refuses everything, and says so once at
 * boot rather than being invisibly restrictive. When P13 lands, this guard is
 * replaced by `@Roles()` + `RolesGuard` and the decorator below is re-pointed;
 * the controllers do not change.
 *
 * `@AdminOnly()` is deliberately not the *only* thing protecting these routes:
 * the global `JwtAuthGuard` runs first and rejects an unauthenticated request
 * before this guard is consulted.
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
  type OnModuleInit,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiForbiddenResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';

export const ADMIN_ONLY_KEY = 'jeiger:adminOnly';

/**
 * The role P13 will grant to the Super Admin. Named here because the guard has
 * to compare against something; the enum of all sixteen roles is P13's.
 */
export const SUPER_ADMIN_ROLE = 'super_admin';

/** The slice of the request this guard reads. P10 puts the real shape here. */
interface RequestWithUser {
  user?: { id?: string; roles?: readonly string[] };
}

@Injectable()
export class AdminGuard implements CanActivate, OnModuleInit {
  private readonly logger = new Logger(AdminGuard.name);

  constructor(private readonly reflector: Reflector) {}

  onModuleInit(): void {
    this.logger.warn(
      'AdminGuard is a placeholder: internal roles arrive in P13. ' +
        'Until then it grants nothing, so every @AdminOnly() route answers 403.',
    );
  }

  canActivate(context: ExecutionContext): boolean {
    const adminOnly = this.reflector.getAllAndOverride<boolean>(ADMIN_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (adminOnly !== true) return true;

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    if (request.user?.roles?.includes(SUPER_ADMIN_ROLE) === true) return true;

    // No reason string beyond "forbidden": telling an unauthorised caller which
    // role it is missing is a map of the admin surface.
    throw new ForbiddenException('Administrator access is required.');
  }
}

/**
 * Mark a controller or handler as reachable only by an internal admin role, and
 * document the two failure responses in Swagger while we are here.
 */
export const AdminOnly = (): MethodDecorator & ClassDecorator =>
  applyDecorators(
    SetMetadata(ADMIN_ONLY_KEY, true),
    UseGuards(AdminGuard),
    ApiUnauthorizedResponse({ description: 'No or invalid access token.' }),
    ApiForbiddenResponse({ description: 'The caller holds no internal admin role.' }),
  );
