/**
 * `/api/v1/admin/users` — the support and enforcement console (`AUTH-7`,
 * feature map §1 and §38).
 *
 * **Four permissions across five routes, and the split is the design.** Reading
 * an account is `permission.user.read`, which the Read-only Auditor holds;
 * suspending is `permission.user.suspend`, banning is `permission.user.ban` and
 * impersonating is `permission.user.impersonate`, none of which it holds and
 * none of which Customer Support and Trust & Safety hold identically. That is
 * how feature map §38's sixteen roles become sixteen *different* consoles
 * without sixteen controllers.
 *
 * **Every mutation writes `admin_audit`** — inside the transaction for a status
 * change, and at both ends of an impersonation. CLAUDE.md requires it and PRD
 * §8 Auditability is what it is for.
 *
 * **Stopping an impersonation is not here.** It is `DELETE /me/impersonation`
 * in `me-impersonation.controller.ts`, and it has to be outside `@AdminOnly()`
 * for a reason worth stating: the caller holds a principal for the *subject*,
 * who holds no internal role at all, so a stop route on this controller would
 * be refused by the very guard that makes impersonation safe.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  AdminUserSummary,
  ImpersonationSession,
  PermissionKey,
  UserStatusAction,
} from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../current-user.decorator.js';
import {
  AdminUserIdParamDto,
  AdminUserSearchDto,
  AdminUserSummaryResponse,
  ImpersonationSessionResponse,
  ImpersonationStartDto,
  UserStatusChangeDto,
} from '../dto/admin-users.dto.js';
import type { Principal } from '../identity.types.js';
import { AdminUsersService, UserStatusRejectedError } from './admin-users.service.js';

/**
 * Which permission each of feature map §1's four verbs actually needs.
 *
 * `unban` is `permission.user.ban` rather than a fourth key: reversing a ban is
 * the same decision as making one, taken by the same role, and a separate
 * permission would be one nothing distinguishes. `reinstate` is its own,
 * because lifting a suspension is a support action and banning is an
 * enforcement one — which is the split §38 draws between Customer Support and
 * Trust & Safety.
 */
const PERMISSION_FOR_ACTION = {
  suspend: 'permission.user.suspend',
  ban: 'permission.user.ban',
  unban: 'permission.user.ban',
  reinstate: 'permission.user.reinstate',
} as const satisfies Record<UserStatusAction, PermissionKey>;
import { ImpersonationRejectedError, ImpersonationService } from './impersonation.service.js';

@ApiTags('admin/users')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/users', version: '1' })
export class AdminUsersController {
  constructor(
    private readonly users: AdminUsersService,
    private readonly impersonation: ImpersonationService,
    private readonly rbac: RbacService,
  ) {}

  @Get()
  @RequiresPermission('permission.user.read')
  @ApiOperation({
    summary: 'Find one account by id, address or phone number (feature map §38).',
    description:
      'Exactly one of `id` or `identifier`. The identifier is resolved through the blind index, ' +
      'so it is an exact-match lookup: an operator who already knows an address can find the ' +
      'account, and nobody can browse the user table by one.',
  })
  @ApiOkResponse({ type: AdminUserSummaryResponse })
  @ApiNotFoundResponse({ description: 'No account matches.' })
  async search(@Query() query: AdminUserSearchDto): Promise<AdminUserSummary> {
    if ((query.id === undefined) === (query.identifier === undefined)) {
      throw new BadRequestException('Search by exactly one of id or identifier.');
    }

    const user =
      query.id === undefined
        ? await this.users.findByIdentifier(query.identifier as string)
        : await this.users.findById(query.id);

    // The same 404 for "no such account" and "that address belongs to nobody",
    // because the two are the same fact and this route is already behind
    // `permission.user.read`.
    if (user === null) throw new NotFoundException('No account matches.');
    return this.users.summarise(user);
  }

  @Get(':id')
  @RequiresPermission('permission.user.read')
  @ApiOperation({ summary: 'One account by id.' })
  @ApiOkResponse({ type: AdminUserSummaryResponse })
  @ApiNotFoundResponse({ description: 'No such account.' })
  async findOne(@Param() params: AdminUserIdParamDto): Promise<AdminUserSummary> {
    const user = await this.users.findById(params.id);
    if (user === null) throw new NotFoundException('No such account.');
    return this.users.summarise(user);
  }

  /**
   * Suspend, ban, unban or reinstate.
   *
   * One route for the four verbs rather than four routes, because they are one
   * decision — "what state should this account be in, and why" — and splitting
   * them would let a client send `ban` to the reinstate route and be told
   * nothing useful.
   *
   * The decorator names the **coarse** permission, so the route sweep sees a
   * mutating POST gated by a mutating permission. The verb's own permission is
   * checked below, where the body has been parsed: which permission a request
   * needs depends on what it asks for, and a decorator cannot see that. Feature
   * map §38 gives banning to Trust & Safety and not to Customer Support, and
   * that distinction is exactly what would be lost by checking only the coarse
   * one.
   */
  @Post(':id/status')
  @RequiresPermission('permission.user.suspend')
  @ApiOperation({
    summary: 'Suspend, ban, unban or reinstate an account (feature map §1).',
    description:
      'The reason is mandatory and lands in admin_audit inside the same transaction as the ' +
      'change. Suspending and banning revoke every session the account holds.',
  })
  @ApiOkResponse({ type: AdminUserSummaryResponse })
  async changeStatus(
    @CurrentUser() principal: Principal,
    @Param() params: AdminUserIdParamDto,
    @Body() body: UserStatusChangeDto,
  ): Promise<AdminUserSummary> {
    if (!(await this.rbac.can(principal.id, PERMISSION_FOR_ACTION[body.action]))) {
      throw new ForbiddenException('You may not perform this action.');
    }

    try {
      return await this.users.changeStatus({
        actorId: principal.id,
        userId: params.id,
        action: body.action,
        reason: body.reason,
      });
    } catch (error) {
      throw statusErrorToHttp(error);
    }
  }

  @Post(':id/impersonation')
  @RequiresPermission('permission.user.impersonate')
  @ApiOperation({
    summary: 'Begin acting as this account (feature map §1, PRD AUTH-7).',
    description:
      'A reason is required — a request without one is 400. Answers a short-lived access token ' +
      'for a real, revocable session carrying the `imp` banner claim, and no refresh token. An ' +
      'account holding an internal role cannot be impersonated.',
  })
  @ApiCreatedResponse({ type: ImpersonationSessionResponse })
  async startImpersonation(
    @CurrentUser() principal: Principal,
    @Param() params: AdminUserIdParamDto,
    @Body() body: ImpersonationStartDto,
  ): Promise<ImpersonationSession> {
    try {
      return await this.impersonation.start({
        operator: { id: principal.id, impersonatedBy: principal.impersonatedBy },
        subjectId: params.id,
        reason: body.reason,
      });
    } catch (error) {
      throw impersonationErrorToHttp(error);
    }
  }
}

function statusErrorToHttp(error: unknown): Error {
  if (!(error instanceof UserStatusRejectedError)) return error as Error;

  switch (error.reason) {
    case 'not_found':
      return new NotFoundException(error.message);
    case 'already':
      return new ConflictException(error.message);
    default:
      return new BadRequestException(error.message);
  }
}

function impersonationErrorToHttp(error: unknown): Error {
  if (!(error instanceof ImpersonationRejectedError)) return error as Error;

  switch (error.reason) {
    case 'not_found':
      return new NotFoundException(error.message);
    case 'internal_role':
    case 'not_active':
      return new ForbiddenException(error.message);
    default:
      return new BadRequestException(error.message);
  }
}
