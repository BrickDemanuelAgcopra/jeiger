/**
 * Saved segments (P100e · `NET-1`; feature map §27 row 3; ADR-140).
 *
 * Its own path, `/broadcast-segments`, rather than `/broadcasts/segments`:
 * `BroadcastsController` owns `GET /broadcasts/:id`, and two controllers
 * registering overlapping patterns resolve by registration order, silently
 * (`route-shadowing.e2e.test.ts`). The literal `count` route is declared before
 * `:id`.
 *
 * **No `@Requires()`**, waived `universal` in the sweep for the broadcasts'
 * reason: §29 sells no tier of segmentation (q933), so a feature key would
 * refuse every organizer at `plan` (q543). What gates them is asked in
 * `SegmentService`: the `broadcast_segments` flag and the subject owner's
 * `mayBroadcast`.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  SegmentCreateSchema,
  SegmentPreviewRequestSchema,
  SegmentUpdateSchema,
  type SegmentCount,
  type SegmentList,
  type SegmentView,
} from '@jeiger/contracts';

import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../../entitlement/can/entitlement-context.js';
import {
  CurrentUser,
  type RequestWithPrincipal,
} from '../../../identity/current-user.decorator.js';
import type { Principal } from '../../../identity/identity.types.js';
import { translateBroadcastError } from '../broadcast-errors.js';
import type { BroadcastActor } from '../broadcast.service.js';
import {
  CreateSegmentDto,
  SegmentCountResponse,
  SegmentDraftDto,
  SegmentIdParamDto,
  SegmentListResponse,
  SegmentResponse,
  SegmentSubjectQueryDto,
  UpdateSegmentDto,
} from './segment.dto.js';
import { SegmentService } from './segment.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

function actorOf(principal: Principal, request: ActorRequest): BroadcastActor {
  return { userId: principal.id, entitlement: buildEntitlementContext(request) };
}

/**
 * The fields that were sent, as a plain object: a class-transformer instance
 * holds an own `undefined` for every optional field, which `.strict()` refuses
 * (`audienceOf`'s lesson, P88a).
 */
function sent(body: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}

const MALFORMED = '`validation_failed` — the rules do not parse, with `fieldErrors`.';
const REFUSED =
  '`invalid` with `details.fieldErrors` (a group not in the network, an event not the ' +
  'subject’s, a taken name), or `segments_full`.';

@ApiTags('notifications')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'broadcast-segments', version: '1' })
export class SegmentsController {
  constructor(private readonly segments: SegmentService) {}

  @Get()
  @ApiOperation({
    summary: 'A group’s or a network’s saved segments, by name (NET-1).',
    description: 'For anybody who may broadcast to it. Not behind the flag.',
  })
  @ApiOkResponse({ type: SegmentListResponse })
  @ApiForbiddenResponse({ description: '`not_permitted`.' })
  @ApiNotFoundResponse({ description: 'No such group or network.' })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Query() query: SegmentSubjectQueryDto,
  ): Promise<SegmentList> {
    return translateBroadcastError(async () =>
      this.segments.list(actorOf(principal, request), query.subjectType, query.subjectId),
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Save a segment (NET-1).',
    description:
      'A name and up to five rules, ANDed, over the subject’s members. At most ' +
      '`broadcast.segments_max_per_subject` per group or network; names are unique per subject.',
  })
  @ApiCreatedResponse({ type: SegmentResponse })
  @ApiBadRequestResponse({ description: MALFORMED })
  @ApiForbiddenResponse({ description: '`flag` or `not_permitted`.' })
  @ApiUnprocessableEntityResponse({ description: REFUSED })
  async create(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: CreateSegmentDto,
  ): Promise<SegmentView> {
    const input = SegmentCreateSchema.parse(sent(body));
    return translateBroadcastError(async () =>
      this.segments.create(actorOf(principal, request), input, new Date()),
    );
  }

  @Post('count')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'How many members an unsaved definition matches now (NET-1).',
    description: 'The builder’s live count. A `POST` because the rules are a body.',
  })
  @ApiOkResponse({ type: SegmentCountResponse })
  @ApiBadRequestResponse({ description: MALFORMED })
  @ApiForbiddenResponse({ description: '`flag` or `not_permitted`.' })
  @ApiUnprocessableEntityResponse({ description: '`invalid` with `details.fieldErrors`.' })
  async countDraft(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: SegmentDraftDto,
  ): Promise<SegmentCount> {
    const input = SegmentPreviewRequestSchema.parse(sent(body));
    return translateBroadcastError(async () =>
      this.segments.countDraft(actorOf(principal, request), input, new Date()),
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'One saved segment (NET-1).' })
  @ApiOkResponse({ type: SegmentResponse })
  @ApiNotFoundResponse({ description: 'No such segment you may read.' })
  async get(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: SegmentIdParamDto,
  ): Promise<SegmentView> {
    return translateBroadcastError(async () =>
      this.segments.get(actorOf(principal, request), params.id),
    );
  }

  @Get(':id/count')
  @ApiOperation({ summary: 'How many members a saved segment matches now (NET-1).' })
  @ApiOkResponse({ type: SegmentCountResponse })
  @ApiForbiddenResponse({ description: '`flag`.' })
  @ApiNotFoundResponse({ description: 'No such segment you may read.' })
  async countSaved(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: SegmentIdParamDto,
  ): Promise<SegmentCount> {
    return translateBroadcastError(async () =>
      this.segments.countSaved(actorOf(principal, request), params.id, new Date()),
    );
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Rename a segment or change its rules (NET-1).',
    description: 'A campaign already sent keeps the rules it was sent with.',
  })
  @ApiOkResponse({ type: SegmentResponse })
  @ApiBadRequestResponse({ description: MALFORMED })
  @ApiForbiddenResponse({ description: '`flag`.' })
  @ApiNotFoundResponse({ description: 'No such segment you may read.' })
  @ApiUnprocessableEntityResponse({ description: '`invalid` with `details.fieldErrors`.' })
  async update(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: SegmentIdParamDto,
    @Body() body: UpdateSegmentDto,
  ): Promise<SegmentView> {
    const change = SegmentUpdateSchema.parse(sent(body));
    return translateBroadcastError(async () =>
      this.segments.update(actorOf(principal, request), params.id, change, new Date()),
    );
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a segment (NET-1).',
    description: 'Not behind the flag. Campaigns already sent to it keep their rules and figures.',
  })
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiNotFoundResponse({ description: 'No such segment you may read.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: SegmentIdParamDto,
  ): Promise<void> {
    await translateBroadcastError(async () =>
      this.segments.delete(actorOf(principal, request), params.id),
    );
  }
}
