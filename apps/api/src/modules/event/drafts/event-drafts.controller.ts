/**
 * `/events/drafts` — PDD §7 step 5, and the far end of `HOME-3`'s Create Event.
 *
 * `products.controller.ts` has pointed here since P20: *"`create_event` is the
 * one action that will gain a gate, and it will gain it where the event is
 * actually created: `POST /events/drafts` is P23's, behind
 * `@Requires('event.create.meetup' | 'event.create.date')`."* This is that.
 *
 * ## The gate depends on the body, which is why `@Requires` grew a selector
 *
 * A Meetup Event and a Date Event are different capabilities on different
 * plans, and a Date Event also needs Date Mode — PDD §6 step 3. One static key
 * cannot say that. `@Requires({ anyOf, select })` resolves the right one from
 * `type`, still runs all six pipeline steps once, still consumes once, and
 * still validates both keys at decoration time. `requires.decorator.ts` records
 * why that beat two routes or a `can()` call inside the service.
 *
 * The refusal is what makes the gate worth having here rather than on the card:
 * a Free user tapping *Date Event* gets a 403 with `reason: 'plan'` and an
 * `upgradePath`, which is the upsell. Recording the tap in
 * `product_action_log` is not creating an event and stays ungated, exactly as
 * `ProductsController` says.
 *
 * ## Everything else about a draft is private
 *
 * Read, list and delete are all scoped to `@CurrentUser()`, and somebody else's
 * draft is a **404**. A draft says which product a named person was thinking
 * about; a 403 would confirm one exists at that id, which is the browsing
 * history the 404 exists to keep private.
 *
 * **Delete carries no `@Requires()`**, and that asymmetry with `create` is
 * deliberate: the capability being sold is *making* an event, and a plan that
 * could refuse to let somebody throw away their own draft would be holding
 * their data hostage to a downgrade. P35's sweep records the waiver as
 * `universal`.
 *
 * ## What this controller is not
 *
 * There is no submit here. P43 added it beside this, as `POST /events` with a
 * `draftId`: `EventService.create` reads the draft, writes the event and its
 * themes, and stamps `converted_event_id` in one transaction.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  DEFAULT_PAGE_SIZE,
  EVENT_DRAFT_FEATURE_KEYS,
  type EventDraftType,
} from '@jeiger/contracts';

import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  CreateEventDraftDto,
  EventDraftParamDto,
  EventDraftResponse,
  ListEventDraftsQueryDto,
} from './dto/event-draft.dto.js';
import { EventDraftRejectedError, EventDraftService } from './event-draft.service.js';

/**
 * The two keys this route may gate on, and how it picks.
 *
 * Declared beside the handler rather than inline so the pairing is one thing to
 * read: `EVENT_DRAFT_FEATURE_KEYS` is the catalogued map in
 * `@jeiger/contracts`, typed total over `EventDraftType`, so adding a third
 * draft type without stating its capability is a compile error rather than an
 * ungated route.
 *
 * An unrecognised `type` cannot reach here — `CreateEventDraftDto`'s `@IsIn`
 * answers first with a 400 — but the fallback is the *narrower* of the two
 * anyway, because a selector that guessed wide would be a gate that guessed in
 * the caller's favour.
 */
const DRAFT_GATE = {
  anyOf: [EVENT_DRAFT_FEATURE_KEYS.meetup, EVENT_DRAFT_FEATURE_KEYS.date],
  select: (request: { body?: unknown }): (typeof EVENT_DRAFT_FEATURE_KEYS)[EventDraftType] => {
    const type = (request.body as { type?: unknown } | undefined)?.type;
    return type === 'date' ? EVENT_DRAFT_FEATURE_KEYS.date : EVENT_DRAFT_FEATURE_KEYS.meetup;
  },
} as const;

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/drafts', version: '1' })
export class EventDraftsController {
  constructor(private readonly drafts: EventDraftService) {}

  /**
   * `POST /events/drafts` — seed the event form from a masonry card.
   *
   * Idempotent per person, product and type: tapping Create Event twice on one
   * card answers with the same draft rather than making a second. The status is
   * still 201, because from the caller's side the outcome is identical and a
   * 200-versus-201 split would leak whether they had tapped before.
   */
  @Post()
  @Requires(DRAFT_GATE)
  @ApiOperation({
    summary: 'Open a pre-filled event draft from a product card or a match.',
    description:
      'Seeds the Theme from the product, the venue from its business when that listing is ' +
      'bookable, and the category and currency from the product. `HOME-4`, PDD §7 step 5. ' +
      'P69 · `DATE-6`: `matchId` (Suggest a Date, `type: date` only, behind the ' +
      '`suggest_a_date` flag) names the other person of an active match, who becomes the ' +
      'Date Event’s participant when the draft is converted.',
  })
  @ApiCreatedResponse({ type: EventDraftResponse })
  @ApiNotFoundResponse({ description: 'No such product, or no such active match of yours.' })
  @ApiUnprocessableEntityResponse({
    description: 'TASK-294: `variant_unavailable` — the option named cannot be bought.',
  })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateEventDraftDto,
    @Req() request: EntitlementRequest,
  ): Promise<EventDraftResponse> {
    return translate(async () =>
      this.drafts.create(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        {
          type: body.type,
          fromProductId: body.fromProductId,
          venueBusinessId: body.venueBusinessId,
          matchId: body.matchId,
          variantId: body.variantId,
        },
      ),
    );
  }

  /**
   * `GET /events/drafts` — this person's open drafts.
   *
   * Not gated: reading what you already made is not creating anything, and a
   * plan that lapsed should not hide the drafts it produced.
   */
  @Get()
  @ApiOperation({ summary: 'Every draft of yours that has not become an event.' })
  @ApiOkResponse({ type: [EventDraftResponse] })
  async list(
    @CurrentUser() principal: Principal,
    @Query() query: ListEventDraftsQueryDto,
  ): Promise<EventDraftResponse[]> {
    return this.drafts.listOpen(principal.id, query.limit ?? DEFAULT_PAGE_SIZE);
  }

  @Get(':draftId')
  @ApiOperation({ summary: 'One draft of yours.' })
  @ApiOkResponse({ type: EventDraftResponse })
  @ApiNotFoundResponse({ description: 'No such draft — including one that is somebody else’s.' })
  async get(
    @CurrentUser() principal: Principal,
    @Param() params: EventDraftParamDto,
  ): Promise<EventDraftResponse> {
    return translate(async () => this.drafts.get(principal.id, params.draftId));
  }

  /**
   * `DELETE /events/drafts/:draftId` — discard one.
   *
   * No `@Requires`: throwing away your own row is not a capability anybody
   * sells, and gating it would mean a lapsed plan leaving drafts nobody can
   * clear — the argument `ProductsController` records about `@Requires` with
   * no entitlement behind it.
   */
  @Delete(':draftId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Discard a draft you decided against.' })
  @ApiNoContentResponse({ description: 'Gone, or never there.' })
  @ApiNotFoundResponse({ description: 'No such draft — including one that is somebody else’s.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: EventDraftParamDto,
  ): Promise<void> {
    return translate(async () => this.drafts.remove(principal.id, params.draftId));
  }
}

/**
 * Domain refusals to HTTP.
 *
 * One reason and one status today, and the shape is still a mapper rather than
 * a `try` per handler — the `products.controller.ts` arrangement — because P43
 * adds the ones a submit produces (a draft already converted, a product that
 * went archived) and they belong beside this one.
 */
async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof EventDraftRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      // P69: the `suggest_a_date` flag, in the pipeline's own refusal shape.
      if (error.reason === 'flag') {
        throw new ForbiddenException({ message: error.message, reason: 'flag' });
      }
      // TASK-294: an option of the product that cannot be bought.
      if (error.reason === 'variant_unavailable') {
        throw new UnprocessableEntityException({ message: error.message, reason: error.reason });
      }
      // P43: a preselected venue that is not bookable; P69: a match on a Meetup draft.
      throw new BadRequestException({ message: error.message, reason: error.reason });
    }
    throw error;
  }
}
