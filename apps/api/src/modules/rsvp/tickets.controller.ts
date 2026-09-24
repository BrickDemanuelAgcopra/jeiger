/**
 * The ticketing routes (`RSVP-4`; feature map §14 row 5, §28 row 4; P86b).
 *
 * | Route | Gate |
 * |---|---|
 * | `GET /events/:eventId/tickets/tiers` | `@Public()`; the event's visibility |
 * | `GET`/`POST /events/:eventId/tickets/manage/tiers` | `@Requires('event.ticketing')`, editors |
 * | `PUT`/`DELETE …/manage/tiers/:tierId` | `@Requires('event.ticketing')`, editors, audited |
 * | `GET`/`POST …/manage/promo-codes`, `PUT`/`DELETE …/:promoId` | `@Requires('event.ticketing')`, editors, audited |
 * | `GET /events/:eventId/tickets/sales` | none — waived `universal`; editors only (404 otherwise) |
 * | `POST /events/:eventId/tickets/quote` | none — waived `universal`; a price, not a purchase |
 * | `POST /events/:eventId/tickets/orders` | none — waived `universal`; `Idempotency-Key` required |
 * | `POST …/orders/:orderId/refund` | none — waived `universal`; editors only, audited |
 * | `GET /me/tickets`, `GET /me/tickets/:orderId` | none — a read of your own orders |
 *
 * ## Why the organizer's routes carry a key and the buyer's do not
 *
 * §29's matrix sells **ticketing** — the organizer's capability to charge for an
 * event — so every route that changes what is on sale carries
 * `@Requires('event.ticketing')`, and the `event_ticketing` flag gates that key
 * so `can()` asks it at step 1.
 *
 * Buying is not a capability §29 sells any tier of, so the buyer's routes carry
 * **no `@Requires()`**: a feature key on the checkout would refuse **every**
 * buyer at `can()`'s `plan` step rather than gate anything (PRD §12 q543, the
 * rule P83a wrote down). They are waived `universal` in
 * `test/requires-sweep.e2e.test.ts`, and `TicketCheckoutService` asks the flag
 * itself, in the buyer's own context — which is what makes switching ticketing off in one
 * country stop sales there rather than only stop organizers creating tiers.
 *
 * What a plan does sell on the buyer's side is `fee.exempt`, and that is asked
 * where the fee is decided, never at the door.
 *
 * ## Order matters
 *
 * The organizer's routes sit under a **`manage/` segment** rather than beside
 * the buyer's, so no literal path can ever be shadowed by a parameterised one
 * declared earlier — P54's rule, and P82b's across controllers: Nest matches in
 * declaration order and does not fall through, so `GET /tickets/:tierId` would
 * silently answer `GET /tickets/sales` with the wrong projection.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  TicketOrderInputSchema,
  TicketPromoInputSchema,
  TicketTierInputSchema,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { RsvpEventParamDto } from './dto/rsvp.dto.js';
import {
  EventTicketOrderParamDto,
  TicketCheckoutResponse,
  TicketOrderDto,
  TicketOrderParamDto,
  TicketOrderResponse,
  TicketPromoDto,
  TicketPromoParamDto,
  TicketPromoResponse,
  TicketQuoteResponse,
  TicketRefundDto,
  TicketSalesResponse,
  TicketTierDto,
  TicketTierParamDto,
  TicketTierResponse,
} from './dto/ticket.dto.js';
import { actorOf, parse, type ActorRequest } from './rsvp.controller.js';
import { translateRsvpError } from './rsvp-errors.js';
import { TicketCatalogueService } from './tickets/ticket-catalogue.service.js';
import { TicketCheckoutService } from './tickets/ticket-checkout.service.js';
import { TicketOrderService } from './tickets/ticket-order.service.js';
import { TicketViewsService } from './tickets/ticket-views.service.js';
import { toOrderView } from './tickets/ticket-views.mapper.js';
import { TicketStore } from './tickets/ticket.store.js';

/*
 * No class-level `@ApiBearerAuth()`: one route here is `@Public()`, and the
 * contract sweep checks both directions — a public route that claims a bearer
 * scheme tells a logged-out visitor to sign in to read a price list. Each
 * authenticated route says so for itself, which is `RsvpSettingsController`'s
 * arrangement.
 */
@ApiTags('rsvps')
@Controller({ path: 'events/:eventId/tickets', version: '1' })
export class EventTicketsController {
  constructor(
    private readonly catalogue: TicketCatalogueService,
    private readonly checkout: TicketCheckoutService,
    private readonly orders: TicketOrderService,
    private readonly views: TicketViewsService,
    private readonly store: TicketStore,
  ) {}

  /*
   * ------------------------------------------------------------- the buyer
   */

  @Get('tiers')
  @Public()
  @ApiOperation({
    summary: 'What is on sale for this event (RSVP-4).',
    description:
      'Everything that is not a draft, with what is left of each. A sold-out tier stays on the ' +
      'list so a page can say so, rather than silently losing a row somebody linked to.',
  })
  @ApiOkResponse({ type: [TicketTierResponse] })
  @ApiNotFoundResponse({ description: 'No such event, or you may not see it.' })
  async tiers(
    /*
     * `@Req()` and not `@CurrentUser()`, which is `RsvpSettingsController`'s
     * arrangement and the only one that works on a `@Public()` route.
     *
     * `@CurrentUser()` **throws `UnauthorizedException` when there is no
     * principal** — its own header says a `@Public()` route carrying it is "a
     * combination that cannot be satisfied" — and a parameter decorator runs
     * before the handler, so the annotation `Principal | null` was a shape the
     * decorator never produced. The price list a logged-out visitor is meant
     * to see answered **401 to every one of them** from P86b until P86c, and
     * no gate saw it: the unit tests call the service, and the contract sweep
     * reads OpenAPI. `test/public-routes.e2e.test.ts` now refuses the pairing
     * across the shipped router.
     */
    @Req() request: RequestWithPrincipal,
    @Param() params: RsvpEventParamDto,
  ): Promise<TicketTierResponse[]> {
    return translateRsvpError(async () =>
      this.catalogue.publicTiers(request.user?.id ?? null, params.eventId),
    );
  }

  @Post('quote')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'What an order would cost, including the service fee and a promo code.',
    description:
      'Writes nothing and holds nothing. A code that does not apply is reported in ' +
      '`promoRejection` rather than refused, so a page can explain it before the card screen.',
  })
  @ApiOkResponse({ type: TicketQuoteResponse })
  @ApiConflictResponse({
    description: 'Ticketing is off, the event is not selling, or a tier is not.',
  })
  async quote(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: TicketOrderDto,
  ): Promise<TicketQuoteResponse> {
    const input = parse(TicketOrderInputSchema, body);
    return translateRsvpError(async () =>
      this.checkout.quote(actorOf(principal, request), params.eventId, input),
    );
  }

  @Post('orders')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Place an order and open its payment (RSVP-4).',
    description:
      'The order holds its places for `ticket.checkout_hold_minutes` and the response carries a ' +
      'Stripe Elements client secret. The places are given when the money arrives, not here.',
  })
  @ApiOkResponse({ type: TicketCheckoutResponse })
  @ApiConflictResponse({
    description: 'Sold out, full, the code ran out, or payouts are not set up.',
  })
  async order(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: TicketOrderDto,
  ): Promise<TicketCheckoutResponse> {
    const input = parse(TicketOrderInputSchema, body);
    return translateRsvpError(async () =>
      this.checkout.checkout(actorOf(principal, request), params.eventId, input),
    );
  }

  /*
   * --------------------------------------------------------- the organizer
   */

  @Get('sales')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'The event’s ticket figures and every order (organizers).',
    description:
      'The ticket half of §28’s organizer Money page. Cost-share settlements are `GET ' +
      '/events/:id/settlement`, and dues and donations are TASK-103’s — each owner answers its own ' +
      'figures.',
  })
  @ApiOkResponse({ type: TicketSalesResponse })
  @ApiNotFoundResponse({ description: 'No such event, or you do not run it.' })
  async sales(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<TicketSalesResponse> {
    return translateRsvpError(async () =>
      this.views.salesFor(actorOf(principal, request), params.eventId),
    );
  }

  @Post('orders/:orderId/refund')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refund an order and release its places (organizers).',
    description:
      'The service fee goes back with it while `ticket.service_fee_refundable` says so, which it ' +
      'does by default.',
  })
  @ApiOkResponse({ type: TicketOrderResponse })
  @ApiConflictResponse({ description: 'That order cannot be refunded.' })
  async refund(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventTicketOrderParamDto,
    @Body() body: TicketRefundDto,
  ): Promise<TicketOrderResponse> {
    return translateRsvpError(async () => {
      // Editors only, and the 404 comes first — both decided inside `refund`,
      // scoped to the event in the path.
      const order = await this.orders.refund(
        params.eventId,
        params.orderId,
        { type: 'organizer', id: principal.id },
        body.reason ?? 'organizer_refund',
      );
      const lines = await this.store.linesOf(order.id);
      return toOrderView(order, lines, { title: null, startsAt: null });
    });
  }
}

/**
 * The organizer's catalogue, under a `manage/` segment of its own so no literal
 * path is ever shadowed by a parameterised one (P54, P82b).
 */
@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/tickets/manage', version: '1' })
export class EventTicketCatalogueController {
  constructor(private readonly catalogue: TicketCatalogueService) {}

  @Get('tiers')
  @ApiOperation({ summary: 'Every tier, drafts included (organizers).' })
  @ApiOkResponse({ type: [TicketTierResponse] })
  async tiers(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<TicketTierResponse[]> {
    return translateRsvpError(async () =>
      this.catalogue.tiers(actorOf(principal, request), params.eventId),
    );
  }

  @Post('tiers')
  @Requires('event.ticketing')
  @ApiOperation({
    summary: 'Add a ticket tier (RSVP-4).',
    description:
      'A tier can only go on sale while the organizer holds a payouts-enabled account: money held ' +
      'for a payee who may never exist is a liability with no owner.',
  })
  @ApiOkResponse({ type: TicketTierResponse })
  @ApiConflictResponse({
    description: 'Not a paid event, too many tiers, or payouts are not set up.',
  })
  async createTier(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: TicketTierDto,
  ): Promise<TicketTierResponse> {
    const input = parse(TicketTierInputSchema, body);
    return translateRsvpError(async () =>
      this.catalogue.createTier(actorOf(principal, request), params.eventId, input),
    );
  }

  @Put('tiers/:tierId')
  @Requires('event.ticketing')
  @ApiOperation({
    summary: 'Edit a tier. A tier that has sold tickets cannot be repriced.',
  })
  @ApiOkResponse({ type: TicketTierResponse })
  @ApiConflictResponse({ description: 'The tier has sales, or payouts are not set up.' })
  async updateTier(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: TicketTierParamDto,
    @Body() body: TicketTierDto,
  ): Promise<TicketTierResponse> {
    const input = parse(TicketTierInputSchema, body);
    return translateRsvpError(async () =>
      this.catalogue.updateTier(actorOf(principal, request), params.eventId, params.tierId, input),
    );
  }

  @Delete('tiers/:tierId')
  @Requires('event.ticketing')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a tier nobody has bought. One with sales is taken off sale.' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: 'The tier has sold tickets.' })
  async deleteTier(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: TicketTierParamDto,
  ): Promise<void> {
    await translateRsvpError(async () =>
      this.catalogue.deleteTier(actorOf(principal, request), params.eventId, params.tierId),
    );
  }

  @Get('promo-codes')
  @ApiOperation({ summary: 'This event’s promo codes (organizers).' })
  @ApiOkResponse({ type: [TicketPromoResponse] })
  async promos(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<TicketPromoResponse[]> {
    return translateRsvpError(async () =>
      this.catalogue.promos(actorOf(principal, request), params.eventId),
    );
  }

  @Post('promo-codes')
  @Requires('event.ticketing')
  @ApiOperation({ summary: 'Add a promo code (RSVP-4).' })
  @ApiOkResponse({ type: TicketPromoResponse })
  @ApiConflictResponse({ description: 'That code is already in use here, or there are too many.' })
  async createPromo(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: TicketPromoDto,
  ): Promise<TicketPromoResponse> {
    const input = parse(TicketPromoInputSchema, body);
    return translateRsvpError(async () =>
      this.catalogue.createPromo(actorOf(principal, request), params.eventId, input),
    );
  }

  @Put('promo-codes/:promoId')
  @Requires('event.ticketing')
  @ApiOperation({
    summary: 'Edit a promo code. The code itself cannot change.',
    description:
      'A code is the thing people have been given; changing it would silently break every link ' +
      'and poster carrying it. Deactivate it and issue another instead.',
  })
  @ApiOkResponse({ type: TicketPromoResponse })
  async updatePromo(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: TicketPromoParamDto,
    @Body() body: TicketPromoDto,
  ): Promise<TicketPromoResponse> {
    const input = parse(TicketPromoInputSchema, body);
    return translateRsvpError(async () =>
      this.catalogue.updatePromo(
        actorOf(principal, request),
        params.eventId,
        params.promoId,
        input,
      ),
    );
  }

  @Delete('promo-codes/:promoId')
  @Requires('event.ticketing')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a promo code. Orders that used it keep the code on the row.' })
  @ApiNoContentResponse()
  async deletePromo(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: TicketPromoParamDto,
  ): Promise<void> {
    await translateRsvpError(async () =>
      this.catalogue.deletePromo(actorOf(principal, request), params.eventId, params.promoId),
    );
  }
}

/** The buyer's wallet. */
@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'me/tickets', version: '1' })
export class MeTicketsController {
  constructor(private readonly views: TicketViewsService) {}

  @Get()
  @ApiOperation({ summary: 'Every ticket order you have placed.' })
  @ApiOkResponse({ type: [TicketOrderResponse] })
  async mine(@CurrentUser() principal: Principal): Promise<TicketOrderResponse[]> {
    return translateRsvpError(async () => this.views.mine(principal.id));
  }

  @Get(':orderId')
  @ApiOperation({
    summary: 'One order — and the read that settles a payment on the way.',
    description:
      'A page opened the instant Stripe finishes asks the ledger before it answers, so a lost ' +
      '`ticket.payment.updated` costs nobody their tickets.',
  })
  @ApiOkResponse({ type: TicketOrderResponse })
  @ApiNotFoundResponse({ description: 'No such order of yours.' })
  async one(
    @CurrentUser() principal: Principal,
    @Param() params: TicketOrderParamDto,
  ): Promise<TicketOrderResponse> {
    return translateRsvpError(async () => this.views.myOrder(principal.id, params.orderId));
  }
}
