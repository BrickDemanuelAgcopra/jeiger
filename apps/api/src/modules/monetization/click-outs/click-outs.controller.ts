/**
 * Tracked click-outs (TASK-339 · `MON-6`, PRD §12 q1519).
 *
 * | Route | Gate |
 * | --- | --- |
 * | `POST /businesses/:id/click-outs` | `@Public()`, throttled: a visitor's tap on a booking link |
 * | `GET /businesses/:id/click-outs` | `permission.business.analytics` at the listing: the newest clicks |
 * | `GET /businesses/:id/click-outs/summary` | `permission.business.analytics` at the listing |
 * | `GET /admin/click-outs` | `@AdminOnly()` + `permission.analytics.view`: the newest clicks |
 * | `GET /admin/click-outs/summary` | `@AdminOnly()` + `permission.analytics.view` |
 *
 * The write is a beacon: it takes no account, no time and no destination from
 * the client, and answers 204 whatever happened to the token, so a replay
 * learns nothing.
 *
 * **No `@Requires()` on the write**: it is a visitor's tap, made signed out as
 * often as signed in, and feature map §29 sells no tier of following a link.
 * The throttle bounds it, and a count names nobody.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  ClickOutWriteSchema,
  REFERRAL_LIST_DEFAULT_LIMIT,
  clickOutRangeDays,
  type AdminClickOutList,
  type ClickOutList,
  type ClickOutSummary,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import {
  AdminClickOutListQueryDto,
  ClickOutDto,
  ClickOutListQueryDto,
  ClickOutSummaryQueryDto,
} from './click-out.dto.js';
import { ClickOutService } from './click-out.service.js';

@ApiTags('click-outs')
@Controller({ path: 'businesses/:businessId/click-outs', version: '1' })
export class ClickOutsController {
  constructor(private readonly clicks: ClickOutService) {}

  @Post()
  @Public()
  @InvitationThrottle()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Record that a visitor followed this listing’s booking link to another site.',
    description:
      'Names nobody and stores no destination. One click per `token`; the answer is the same either way.',
  })
  @ApiNoContentResponse({ description: 'Recorded, or already recorded.' })
  async record(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: ClickOutDto,
  ): Promise<void> {
    const parsed = ClickOutWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'The request is not valid.');
    }
    await this.clicks.record(businessId, parsed.data);
  }

  @Get()
  @ApiBearerAuth()
  @RequiresPermission('permission.business.analytics', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'This listing’s newest click-outs: which link, from which surface, when.',
    description: 'Names nobody: a click stores no account. `total` counts every click recorded.',
  })
  @ApiOkResponse({ description: '`ClickOutList`.' })
  list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: ClickOutListQueryDto,
  ): Promise<ClickOutList> {
    return this.clicks.list(businessId, query.limit ?? REFERRAL_LIST_DEFAULT_LIMIT);
  }

  @Get('summary')
  @ApiBearerAuth()
  @RequiresPermission('permission.business.analytics', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'This listing’s click-outs over the last days, by kind of link and by day.',
  })
  @ApiOkResponse({ description: '`ClickOutSummary`.' })
  summary(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: ClickOutSummaryQueryDto,
  ): Promise<ClickOutSummary> {
    return this.clicks.summary(businessId, clickOutRangeDays(query.days));
  }
}

@ApiTags('admin-click-outs')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/click-outs', version: '1' })
export class AdminClickOutsController {
  constructor(private readonly clicks: ClickOutService) {}

  @Get()
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'The newest click-outs across every listing, or one listing’s.',
    description: 'Each row names its listing and nobody else.',
  })
  @ApiOkResponse({ description: '`AdminClickOutList`.' })
  list(@Query() query: AdminClickOutListQueryDto): Promise<AdminClickOutList> {
    return this.clicks.adminList(
      query.businessId ?? null,
      query.limit ?? REFERRAL_LIST_DEFAULT_LIMIT,
    );
  }

  @Get('summary')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({ summary: 'Click-outs across every listing over the last days.' })
  @ApiOkResponse({ description: '`ClickOutSummary`.' })
  summary(@Query() query: ClickOutSummaryQueryDto): Promise<ClickOutSummary> {
    return this.clicks.summary(null, clickOutRangeDays(query.days));
  }
}
