/**
 * `GET /api/v1/products/:productId/events` — "Events with this product" on the
 * product page (TASK-132b · `HOME-8`, `HOME-4`; PRD §12 q1235, q1293).
 *
 * ## Here, not in `modules/business`
 *
 * The path is under `products/` because that is where a reader looks for it
 * (`GroupEventsController`'s reason); the route is served by the module that
 * owns `events` and `event_themes`, and reads no product table. A product id
 * nothing is themed on is an empty page, not a 404: whether the product exists
 * is the business module's answer, and the page asking this has already had it.
 *
 * ## Which events
 *
 * Published ones whose Theme names the product — never a draft, never a
 * cancelled or archived one, and never an unindexed kind (a Date Event, an
 * Elite-only event): a product page is not a participant list, the group page's
 * rule. Of those, the ones `EventAccess.canView` lets this viewer see, so an
 * event in a private group is listed to its members and to nobody else.
 *
 * ## Keyset, cut before the filter
 *
 * The store returns `limit + 1` rows by id; the page is the first `limit` and
 * `nextAfter` is its last id when there was one more. Rows this viewer may not
 * see are dropped after the cut, so a page can be short and still have a next
 * one — the price of deciding group visibility outside the SQL, which is
 * `PublicEventsSource`'s too. The order is the id's (q1293).
 */

import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { UNINDEXED_EVENT_TYPES, type ProductEventPage } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import type { RequestWithPrincipal } from '../identity/current-user.decorator.js';
import { EventAccess } from './access/event-access.service.js';
import { CALENDAR_DEFAULT_LIMIT } from './event.constants.js';
import { EventStore } from './event.store.js';
import { GroupEventSummaryResponse, toGroupEventSummary } from './group-events.controller.js';

export class ProductEventsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  productId!: string;
}

export class ProductEventsQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID('4')
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: CALENDAR_DEFAULT_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ProductEventPageResponse {
  @ApiProperty({ type: [GroupEventSummaryResponse] }) items!: GroupEventSummaryResponse[];
  @ApiProperty({ format: 'uuid', nullable: true }) nextAfter!: string | null;
}

@ApiTags('events')
@Controller({ path: 'products/:productId/events', version: '1' })
export class ProductEventsController {
  constructor(
    private readonly store: EventStore,
    private readonly access: EventAccess,
  ) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'The published events themed on a product, as this viewer may see them.',
  })
  @ApiOkResponse({ type: ProductEventPageResponse })
  async list(
    @Req() request: RequestWithPrincipal,
    @Param() params: ProductEventsParamDto,
    @Query() query: ProductEventsQueryDto,
  ): Promise<ProductEventPage> {
    const viewerId = request.user?.id ?? null;
    const limit = query.limit ?? CALENDAR_DEFAULT_LIMIT;
    const rows = await this.store.forProduct({
      productId: params.productId,
      after: query.after ?? null,
      limit: limit + 1,
      excludedTypes: UNINDEXED_EVENT_TYPES,
    });
    const page = rows.slice(0, limit);
    const visible = await Promise.all(page.map(async (row) => this.access.canView(viewerId, row)));
    return {
      items: page.filter((_, index) => visible[index] === true).map(toGroupEventSummary),
      nextAfter: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}
