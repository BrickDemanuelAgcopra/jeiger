/**
 * Support requests — the member's half and the agent's half (TASK-092g ·
 * `PLAN-2`; feature map §39 "support-tier routing (priority queue SLA)", §38).
 *
 * `POST /me/support-requests` carries **no `@Requires()`**: every account may
 * ask for help, and `support.priority` decides which queue, never whether
 * (waived `universal`). The `support_requests` flag is asked in the service
 * (P82b), and only on filing — a switch turned off stops new requests and
 * never hides the ones somebody is waiting on.
 *
 * `admin/support/requests` reads the queue on `permission.user.read` (the
 * support console's floor) and moves a request on
 * `permission.support.manage`, audited.
 */

import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  SUPPORT_REQUEST_STATUSES,
  type AdminSupportQueue,
  type AdminSupportRequest,
  type SupportRequest,
  type SupportRequestList,
  type SupportRequestStatus,
} from '@jeiger/contracts';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { buildFlagContext, type FlagRequestContext } from '../../flags/flag-context.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { SupportRequestRejectedError, SupportRequestService } from './support-requests.service.js';

type SupportHttpRequest = EntitlementRequest & FlagRequestContext;

export class CreateSupportRequestDto {
  @ApiProperty({ minLength: 3, maxLength: 200 })
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  subject!: string;

  @ApiProperty({ minLength: 10, maxLength: 5_000 })
  @IsString()
  @MinLength(10)
  @MaxLength(5_000)
  body!: string;
}

export class SupportQueueQueryDto {
  @ApiPropertyOptional({
    enum: SUPPORT_REQUEST_STATUSES,
    description: 'Omitted: every request not yet closed.',
  })
  @IsOptional()
  @IsIn(SUPPORT_REQUEST_STATUSES)
  status?: SupportRequestStatus;
}

export class SupportStatusDto {
  @ApiProperty({ enum: SUPPORT_REQUEST_STATUSES })
  @IsIn(SUPPORT_REQUEST_STATUSES)
  status!: SupportRequestStatus;

  @ApiPropertyOptional({
    maxLength: 1_000,
    description: 'Kept in the audit row, not shown to the member.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1_000)
  note?: string;
}

@ApiTags('support')
@ApiBearerAuth()
@Controller({ path: 'me/support-requests', version: '1' })
export class MeSupportRequestsController {
  constructor(private readonly requests: SupportRequestService) {}

  @Post()
  @ApiOperation({
    summary: 'Ask for help (feature map §39, §38).',
    description:
      'Filed in the priority queue when your plan includes priority support (`support.priority`), the standard one otherwise — decided now and kept. `dueAt` is the queue’s promised first answer, `null` where none is configured.',
  })
  @ApiCreatedResponse({ description: 'The request as filed.' })
  async file(
    @CurrentUser() principal: Principal,
    @Req() request: SupportHttpRequest,
    @Body() body: CreateSupportRequestDto,
  ): Promise<SupportRequest> {
    return answer(() =>
      this.requests.file({
        userId: principal.id,
        input: { subject: body.subject.trim(), body: body.body.trim() },
        entitlement: buildEntitlementContext(request),
        flags: buildFlagContext(request),
      }),
    );
  }

  @Get()
  @ApiOperation({ summary: 'The requests you have filed, newest first.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async list(@CurrentUser() principal: Principal): Promise<SupportRequestList> {
    return { items: await this.requests.listFor(principal.id) };
  }
}

@ApiTags('admin/support')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/support/requests', version: '1' })
export class AdminSupportRequestsController {
  constructor(private readonly requests: SupportRequestService) {}

  @Get()
  @RequiresPermission('permission.user.read')
  @ApiOperation({
    summary: 'The support queue: priority first, then the earliest deadline, then the oldest.',
    description:
      'TASK-092g · `compareSupportQueue`. `overdue` is judged at the server’s `now`, which the response carries.',
  })
  @ApiOkResponse({ description: 'The queue, front first.' })
  async queue(@Query() query: SupportQueueQueryDto): Promise<AdminSupportQueue> {
    return this.requests.queue({ status: query.status });
  }

  @Post(':requestId/status')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.support.manage')
  @ApiOperation({ summary: 'Take, return or close a request. Audited.' })
  @ApiOkResponse({ description: 'The request after the move.' })
  async move(
    @CurrentUser() principal: Principal,
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() body: SupportStatusDto,
  ): Promise<AdminSupportRequest> {
    return answer(() =>
      this.requests.move({
        id: requestId,
        status: body.status,
        note: body.note?.trim() || null,
        actorId: principal.id,
      }),
    );
  }
}

async function answer<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof SupportRequestRejectedError)) throw error;
    switch (error.reason) {
      case 'flag':
        throw new ForbiddenException({ reason: 'flag', message: error.message });
      case 'not_found':
        throw new NotFoundException(error.message);
      case 'too_many_open':
      case 'transition':
        throw new ConflictException({ reason: error.reason, message: error.message });
    }
  }
}
