/**
 * Organizer broadcasts (P88a · `NOT-1`, `SOC-4`; feature map §32; ADR-112).
 *
 * **No `@Requires()` on any route**, and the `@Requires` sweep waives them
 * `universal`: §29's matrix sells no tier of broadcasting, so a feature key
 * would refuse every organizer at `plan` (PRD §12 q543). What gates them is
 * asked in `BroadcastService`: the `organizer_broadcasts` flag (the acts that
 * begin something) and the owner's own rule for the subject
 * (`permission.group.broadcast` at a group, an editor or host at an event).
 *
 * The literal routes (`rules`, `audience`, `audience/export`) are declared before
 * `:id`, and `broadcasts.controller.test.ts` asserts the order (P54's rule):
 * `audience` is not a uuid, so `:id` would refuse it with a 400 rather than
 * fall through.
 */

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  BroadcastAudienceSchema,
  type BroadcastAudiencePreview,
  type BroadcastList,
  type BroadcastRules,
  type BroadcastView,
  type ReceivedBroadcast,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  BroadcastAudienceDto,
  BroadcastAudiencePreviewResponse,
  BroadcastAudienceQueryDto,
  BroadcastIdParamDto,
  BroadcastListResponse,
  BroadcastResponse,
  BroadcastRulesResponse,
  BroadcastSubjectQueryDto,
  ReceivedBroadcastResponse,
  SendBroadcastDto,
} from './broadcast.dto.js';
import { badAudience, translateBroadcastError } from './broadcast-errors.js';
import { BroadcastService, type BroadcastActor } from './broadcast.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

function actorOf(principal: Principal, request: ActorRequest): BroadcastActor {
  return { userId: principal.id, entitlement: buildEntitlementContext(request) };
}

/**
 * The DTO as a plain object, with `userIds` present only when it was sent.
 *
 * Not the DTO itself: `class-transformer` builds a class instance, and a class
 * field declared `userIds?: string[]` is an **own property holding
 * `undefined`** under ES2022 class fields — which `.strict()` reads as an
 * unknown key and refuses. Every body was a 400 until a live `api-core` said
 * so (P88a); the service-level unit tests never built a DTO.
 */
export function audienceOf(dto: BroadcastAudienceDto): Record<string, unknown> {
  return {
    kind: dto.kind,
    ...(dto.userIds === undefined ? {} : { userIds: dto.userIds }),
    ...(dto.segmentId === undefined ? {} : { segmentId: dto.segmentId }),
  };
}

@ApiTags('notifications')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'broadcasts', version: '1' })
export class BroadcastsController {
  constructor(private readonly broadcasts: BroadcastService) {}

  @Get('rules')
  @ApiOperation({
    summary: 'What a broadcast composer may offer here (NOT-1).',
    description:
      'Whether broadcasts are on for this caller (`open`), the configured title and body ' +
      'lengths and the two sliding-window limits, resolved for the request’s region. Not ' +
      'behind the flag: it is the read that says the flag is off.',
  })
  @ApiOkResponse({ type: BroadcastRulesResponse })
  async rules(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<BroadcastRules> {
    return this.broadcasts.rules(actorOf(principal, request));
  }

  @Get('audience')
  @ApiOperation({
    summary: 'How many people a broadcast would reach now (NOT-1).',
    description:
      'A group answers `members`; an event answers `attendees` (Going or Maybe), `going`, ' +
      '`maybe` and `waitlist`. A custom segment has nothing to count.',
  })
  @ApiOkResponse({ type: BroadcastAudiencePreviewResponse })
  @ApiForbiddenResponse({
    description: '`flag` — off here; `not_permitted` — not yours to address.',
  })
  @ApiNotFoundResponse({ description: 'No such group or event.' })
  async preview(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Query() query: BroadcastAudienceQueryDto,
  ): Promise<BroadcastAudiencePreview> {
    return translateBroadcastError(async () =>
      this.broadcasts.preview(
        actorOf(principal, request),
        query.subjectType,
        query.subjectId,
        query.audience,
      ),
    );
  }

  @Get('audience/export')
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({
    summary: 'The audience as a CSV — §32’s "Mailchimp-style export" (NOT-1).',
    description:
      'One row per person: account id, display name and the group’s or event’s own facts ' +
      'about them. **No email address and no phone number** (PRD §12 q692). Cells are made ' +
      'inert for a spreadsheet.',
  })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  @ApiUnprocessableEntityResponse({ description: '`export_too_large`.' })
  async export(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Query() query: BroadcastAudienceQueryDto,
  ): Promise<StreamableFile> {
    const file = await translateBroadcastError(async () =>
      this.broadcasts.export(
        actorOf(principal, request),
        query.subjectType,
        query.subjectId,
        query.audience,
      ),
    );
    const bytes = Buffer.from(file.csv, 'utf8');
    return new StreamableFile(bytes, {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="${file.filename}"`,
      length: bytes.length,
    });
  }

  @Get()
  @ApiOperation({
    summary: 'A group’s or an event’s broadcasts, newest first, with their figures (NOT-1).',
    description: 'Not behind the flag: switching broadcasts off does not hide what was sent.',
  })
  @ApiOkResponse({ type: BroadcastListResponse })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Query() query: BroadcastSubjectQueryDto,
  ): Promise<BroadcastList> {
    return translateBroadcastError(async () =>
      this.broadcasts.list(actorOf(principal, request), query.subjectType, query.subjectId),
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Send a broadcast (NOT-1).',
    description:
      'Queued and fanned out a page at a time to the audience as it is when each page runs; ' +
      'the sender is never among the recipients. Delivered by push and in-app; email waits on ' +
      'PRD §12 q247. Limited per group or event (`broadcast.subject_limit`) and per sender ' +
      '(`broadcast.sender_limit`).',
  })
  @ApiCreatedResponse({ type: BroadcastResponse })
  @ApiForbiddenResponse({ description: '`flag` or `not_permitted`.' })
  @ApiUnprocessableEntityResponse({
    description: '`invalid` with `fieldErrors`, or `empty_audience`.',
  })
  @ApiTooManyRequestsResponse({ description: '`throttled`, with `scope` and `resetsAt`.' })
  async send(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: SendBroadcastDto,
  ): Promise<BroadcastView> {
    return translateBroadcastError(async () => {
      const audience = BroadcastAudienceSchema.safeParse(audienceOf(body.audience));
      // `userIds` belongs to a custom segment alone and `segmentId` to a saved
      // one, and each needs its own: the rule the class-validator half cannot say.
      if (!audience.success) throw badAudience(body.subjectType, body.audience.kind);
      return this.broadcasts.send(
        actorOf(principal, request),
        {
          subjectType: body.subjectType,
          subjectId: body.subjectId,
          audience: audience.data,
          title: body.title,
          body: body.body,
        },
        new Date(),
      );
    });
  }

  @Get(':id')
  @ApiOperation({
    summary: 'One broadcast and its campaign figures (NOT-1).',
    description:
      'For its sender, and for anybody who may broadcast to the same group or event now.',
  })
  @ApiOkResponse({ type: BroadcastResponse })
  @ApiNotFoundResponse({ description: 'No such broadcast of yours.' })
  async detail(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: BroadcastIdParamDto,
  ): Promise<BroadcastView> {
    return translateBroadcastError(async () =>
      this.broadcasts.detail(actorOf(principal, request), params.id),
    );
  }
}

@ApiTags('notifications')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/broadcasts', version: '1' })
export class MyBroadcastsController {
  constructor(private readonly broadcasts: BroadcastService) {}

  @Get(':id')
  @ApiOperation({
    summary: 'A broadcast you were sent — where its notification opens (NOT-1).',
    description:
      'The same 404 whether it does not exist or was not sent to you. Not behind the flag.',
  })
  @ApiOkResponse({ type: ReceivedBroadcastResponse })
  @ApiNotFoundResponse({ description: 'No such broadcast sent to you.' })
  async received(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: BroadcastIdParamDto,
  ): Promise<ReceivedBroadcast> {
    return translateBroadcastError(async () =>
      this.broadcasts.received(actorOf(principal, request), params.id, new Date()),
    );
  }
}
