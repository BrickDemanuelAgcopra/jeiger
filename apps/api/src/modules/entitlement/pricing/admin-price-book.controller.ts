/**
 * The price book's admin routes (TASK-092c · `MON-3`; feature map §39
 * "Dynamic pricing engine"; ADR-123) — what TASK-092e's Monetization ▸ Dynamic
 * Pricing console calls.
 *
 * Reads ask `permission.plan.read`, writes `permission.plan.edit`: a price is
 * a term of a plan, and the plan builder's own two permissions already say who
 * may read and who may change one. Every write is audited by the service.
 *
 * `GET …/quote` is the acceptance's "price-book resolution" as a route: it asks
 * `PLAN_PRICING` exactly what the checkout asks, for any country, platform,
 * account (its test variant) and instant (a scheduled price).
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  PriceRowInputSchema,
  PriceTestInputSchema,
  type PriceParityReport,
  type PriceQuote,
  type PriceRow,
  type PriceRowList,
  type PriceTest,
  type PriceTestList,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { PlanIdParamDto } from '../plans/dto/plans.dto.js';
import {
  CreatePriceTestDto,
  EndPriceDto,
  ParityQueryDto,
  PlanFilterQueryDto,
  PlanPriceParamDto,
  PriceParityReportResponse,
  PriceQuoteResponse,
  PriceRowListResponse,
  PriceRowResponse,
  PriceTestIdParamDto,
  PriceTestListResponse,
  PriceTestResponse,
  PriceTestStatusDto,
  QuoteQueryDto,
  SchedulePriceDto,
} from './price-book.dto.js';
import { PriceBookRejectedError, PriceBookService } from './price-book.service.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin', version: '1' })
export class AdminPriceBookController {
  constructor(private readonly book: PriceBookService) {}

  @Get('plans/:id/prices')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({
    summary: 'Every price in a plan’s book, newest first (scheduled, live and ended).',
  })
  @ApiOkResponse({ type: PriceRowListResponse })
  async list(@Param() params: PlanIdParamDto): Promise<PriceRowList> {
    return { items: await this.run(() => this.book.list(params.id)) };
  }

  @Post('plans/:id/prices')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Schedule a price for a country, platform and/or test variant.',
    description:
      'In force from `effectiveFrom` (omitted: now; never in the past) until `effectiveUntil`. The most specific price in force wins — variant, then country, then platform — and among equals the one that took effect last.',
  })
  @ApiCreatedResponse({ type: PriceRowResponse })
  async schedule(
    @CurrentUser() principal: Principal,
    @Param() params: PlanIdParamDto,
    @Body() body: SchedulePriceDto,
  ): Promise<PriceRow> {
    const input = parse(PriceRowInputSchema, body);
    return this.run(() => this.book.schedule(params.id, input, principal.id));
  }

  @Patch('plans/:id/prices/:priceId')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'End a price — the one edit a price allows.',
    description: 'Not in the past, and not a price that has already ended.',
  })
  @ApiOkResponse({ type: PriceRowResponse })
  async end(
    @CurrentUser() principal: Principal,
    @Param() params: PlanPriceParamDto,
    @Body() body: EndPriceDto,
  ): Promise<PriceRow> {
    return this.run(() =>
      this.book.end(params.id, params.priceId, new Date(body.effectiveUntil), principal.id),
    );
  }

  @Delete('plans/:id/prices/:priceId')
  @RequiresPermission('permission.plan.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Withdraw a price that has not taken effect yet.' })
  @ApiNoContentResponse()
  async withdraw(
    @CurrentUser() principal: Principal,
    @Param() params: PlanPriceParamDto,
  ): Promise<void> {
    await this.run(() => this.book.withdraw(params.id, params.priceId, principal.id));
  }

  @Get('plans/:id/quote')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({
    summary: 'What the checkout would charge — the price book resolved for one buyer.',
    description:
      'For a country, platform, account (their price-test variant) and instant. 404 when the plan is not sellable to that buyer.',
  })
  @ApiOkResponse({ type: PriceQuoteResponse })
  async quote(@Param() params: PlanIdParamDto, @Query() query: QuoteQueryDto): Promise<PriceQuote> {
    const quote = await this.run(() =>
      this.book.quote(params.id, {
        country: query.country,
        platform: query.platform,
        userId: query.userId,
        at: query.at === undefined ? undefined : new Date(query.at),
      }),
    );
    if (quote === null) throw new NotFoundException('That plan is not sold to that buyer.');
    return quote;
  }

  @Get('pricing/parity')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({
    summary: 'Web, App Store and Play prices per country, against the parity tolerance.',
    description:
      'Store-price parity of the book itself; `GET /admin/finance/store-parity` lists store *charges* that differed.',
  })
  @ApiOkResponse({ type: PriceParityReportResponse })
  async parity(@Query() query: ParityQueryDto): Promise<PriceParityReport> {
    return this.run(() => this.book.parity(query.planId));
  }

  @Get('pricing/tests')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({ summary: 'Price tests, newest first, optionally for one plan.' })
  @ApiOkResponse({ type: PriceTestListResponse })
  async tests(@Query() query: PlanFilterQueryDto): Promise<PriceTestList> {
    return { items: await this.book.listTests(query.planId) };
  }

  @Post('pricing/tests')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Create a price test (a draft).',
    description:
      'Two to five variants including `control`, shares summing to 10 000 bps. Buyers are assigned by the flags’ hash rollout; a variant’s price is a book row naming it.',
  })
  @ApiCreatedResponse({ type: PriceTestResponse })
  async createTest(
    @CurrentUser() principal: Principal,
    @Body() body: CreatePriceTestDto,
  ): Promise<PriceTest> {
    const input = parse(PriceTestInputSchema, body);
    return this.run(() => this.book.createTest(input, principal.id));
  }

  @Post('pricing/tests/:testId/status')
  @RequiresPermission('permission.plan.edit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start or end a price test.',
    description: 'Draft → running → ended. One running test per plan (409 otherwise).',
  })
  @ApiOkResponse({ type: PriceTestResponse })
  async setStatus(
    @CurrentUser() principal: Principal,
    @Param() params: PriceTestIdParamDto,
    @Body() body: PriceTestStatusDto,
  ): Promise<PriceTest> {
    return this.run(() => this.book.setTestStatus(params.testId, body.status, principal.id));
  }

  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof PriceBookRejectedError)) throw error;
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      if (error.reason === 'conflict') throw new ConflictException(error.message);
      throw new BadRequestException(error.message);
    }
  }
}

/**
 * The contracts schema over a body the pipe has already shaped. A
 * `class-transformer` instance has an own `undefined` for every optional
 * field, which a `.strict()` schema refuses (P88a), so only the fields sent
 * reach zod.
 */
function parse<T extends z.ZodType>(schema: T, body: object): z.infer<T> {
  const sent = Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined),
  ) as Record<string, unknown>;
  const parsed = schema.safeParse(sent);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'That is not a price the book can hold.',
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
