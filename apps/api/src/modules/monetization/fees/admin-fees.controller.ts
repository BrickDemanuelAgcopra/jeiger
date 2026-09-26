/**
 * `/api/v1/admin/fee-schedule` — feature map §40's Monetization ▸ Fee Schedule
 * console (`MON-1`).
 *
 * **Every route carries `@AdminOnly()` *and* names its permission.**
 * `@AdminOnly()` alone is sixteen roles wide; `permission.finance.manage` is
 * what keeps the Read-only Auditor out of the writes, and
 * `test/admin-routes.e2e.test.ts` sweeps the shipped router to prove both
 * halves. Reads take `permission.plan.read` — the *read* half of the pricing
 * surface, which the auditor holds because its `mutating` flag is false.
 *
 * **No `@Requires()` here.** PDD §6's `can()` gates *user* capabilities; the
 * admin surface is gated by internal RBAC instead. `AdminPlansController` says
 * the same thing for the same reason.
 *
 * **There is no update route, and that is the design.** A fee that changed is a
 * new row with a later `effective_date`; the old one is deactivated. An
 * in-place edit would erase the evidence for every invoice raised under the old
 * price, which is precisely what an auditor would come looking for. `PUT` is
 * absent rather than returning 405, so the OpenAPI document says what the
 * console can do.
 *
 * **`GET /preview` is the "why was I charged this" panel.** It returns the
 * whole ranked ladder rather than the winner, because an operator debugging a
 * commission needs to see the rows the winner beat.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { FeeResolverService } from './fee-resolver.service.js';
import { FeeRejectedError, FeeService } from './fee.service.js';
import { FeeCurrencyMismatchError } from './fee.port.js';
import {
  CreateFeeScheduleDto,
  FeePreviewQueryDto,
  FeePreviewResponse,
  FeeScheduleIdParamDto,
  FeeScheduleListResponse,
  FeeScheduleQueryDto,
  FeeScheduleResponse,
  RevenueStreamsQueryDto,
  RevenueStreamsResponse,
} from './dto/fees.dto.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/fee-schedule', version: '1' })
export class AdminFeesController {
  constructor(
    private readonly fees: FeeService,
    private readonly resolver: FeeResolverService,
  ) {}

  @Get()
  @RequiresPermission('permission.plan.read')
  @ApiOperation({
    summary: 'Every fee schedule row, optionally for one stream.',
    description:
      'Includes deactivated and not-yet-effective rows: the history is what makes “the commission was 5% until March” answerable.',
  })
  @ApiOkResponse({ type: FeeScheduleListResponse })
  async list(@Query() query: FeeScheduleQueryDto): Promise<FeeScheduleListResponse> {
    const items = await this.fees.list(query.stream);
    return { items: items as unknown as FeeScheduleResponse[] };
  }

  /**
   * TASK-092d · Monetization ▸ Revenue Streams: every fee stream, the
   * requirement that names it, its rows and whether it is priced — an
   * unpriced stream is listed rather than absent, which is what a fresh
   * deployment is for every stream (PRD §12 q33, q789). A read, so the
   * auditor may run it.
   */
  @Get('streams')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({
    summary: 'Every fee stream, whether it is priced, and the rows that price it.',
    description:
      'Every `FEE_STREAMS` stream in catalogue order with its wave (`launch` = MON-2), the state of each `fee_schedule` row at `at` and what the rows in force cover. Whether a given charge reaches a row is the preview’s question.',
  })
  @ApiOkResponse({ type: RevenueStreamsResponse })
  async streams(@Query() query: RevenueStreamsQueryDto): Promise<RevenueStreamsResponse> {
    const read = await this.fees.streams(query.at === undefined ? new Date() : new Date(query.at));
    return read as unknown as RevenueStreamsResponse;
  }

  /**
   * The preview.
   *
   * A read, so the auditor may run it — which is the point: checking what a fee
   * *would* be is the most useful thing a read-only role can do on this
   * console, and it changes nothing.
   */
  @Get('preview')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({
    summary: 'What this stream would charge on this amount, and every row that applied.',
    description:
      'Runs the same resolver a charge runs. The `candidates` array is the ladder, most specific first; the first entry is the row that applied.',
  })
  @ApiOkResponse({ type: FeePreviewResponse })
  @ApiBadRequestResponse({
    description: 'The resolved row prices in another currency. Fees are never converted.',
  })
  async preview(@Query() query: FeePreviewQueryDto): Promise<FeePreviewResponse> {
    const resolutionQuery = {
      stream: query.stream,
      ...(query.region === undefined ? {} : { region: query.region }),
      ...(query.planId === undefined ? {} : { planId: query.planId }),
      ...(query.partnerId === undefined ? {} : { partnerId: query.partnerId }),
      ...(query.at === undefined ? {} : { at: new Date(query.at) }),
    };

    const candidates = await this.resolver.explain(resolutionQuery);

    try {
      const resolved = await this.resolver.resolveFee(
        resolutionQuery,
        query.amount,
        query.currency,
      );
      return {
        feeAmount: resolved.feeAmount,
        rawAmount: resolved.rawAmount,
        clampedBy: resolved.clampedBy,
        currency: resolved.currency,
        candidates: candidates as unknown as FeeScheduleResponse[],
      };
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        throw new BadRequestException({ message: error.message, reason: 'currency_mismatch' });
      }
      throw error;
    }
  }

  @Post()
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Write a fee schedule row.',
    description:
      'Rows are never edited. A price change is a new row with a later `effectiveDate`; deactivate the one it replaces.',
  })
  @ApiCreatedResponse({ type: FeeScheduleResponse })
  @ApiBadRequestResponse({
    description:
      'A `tiered` row with no ladder, a `pct` row with no value, `min` above `max`, or a percentage out of range. `fieldErrors` names each.',
  })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateFeeScheduleDto,
  ): Promise<FeeScheduleResponse> {
    try {
      const created = await this.fees.create(body, principal.id);
      return created as unknown as FeeScheduleResponse;
    } catch (error) {
      throw mapFeeError(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Deactivate a fee schedule row.',
    description:
      'The row stays, so the price it charged remains readable. Deactivating the only row for a stream means that stream charges no fee, which is what a fresh deployment already does.',
  })
  @ApiNoContentResponse()
  async deactivate(
    @CurrentUser() principal: Principal,
    @Param() params: FeeScheduleIdParamDto,
  ): Promise<void> {
    try {
      await this.fees.deactivate(params.id, principal.id);
    } catch (error) {
      throw mapFeeError(error);
    }
  }
}

/** `FeeRejectedError` is a client error; anything else is not this layer's to interpret. */
function mapFeeError(error: unknown): unknown {
  if (error instanceof FeeRejectedError) {
    return error.reason === 'not_found'
      ? new NotFoundException(error.message)
      : new BadRequestException({
          message: error.message,
          reason: error.reason,
          fieldErrors: error.issues,
        });
  }
  return error;
}
