/**
 * The membership dues routes (`RSVP-5`; feature map §14 row 7, §28 row 4; P103a).
 *
 * | Route | Gate |
 * |---|---|
 * | `GET /groups/:groupId/dues` | none — the plan and your own dues |
 * | `POST /groups/:groupId/dues/subscribe` | none — waived `universal`; `member_dues` in the service; `Idempotency-Key` |
 * | `POST /groups/:groupId/dues/pay` | none — waived `universal`; `Idempotency-Key` |
 * | `DELETE /groups/:groupId/dues` | none — waived `universal`; your own dues |
 * | `GET /groups/:groupId/dues/manage` | `permission.group.dues` at the group |
 * | `GET …/dues/manage/rules` | `permission.group.dues` — what the plan write accepts (TASK-103d) |
 * | `PUT`/`DELETE …/dues/manage/plan` | `@Requires('group.dues')` + `permission.group.dues`; audited |
 * | `POST …/dues/manage/members/:duesId/waive` | `@Requires('group.dues')` + `permission.group.dues`; audited |
 * | `POST …/dues/manage/charges/:chargeId/refund` | `@Requires('group.dues')` + `permission.group.dues`; audited |
 * | `GET /me/dues` | none — a read of your own dues |
 *
 * ## Why the organizer's routes carry a key and the member's do not
 *
 * The ticket routes' reason (ADR-104 §9): §29 sells **dues** — the organizer's
 * capability to charge them — so every route that changes what is charged
 * carries `@Requires('group.dues')`, which the `member_dues` flag gates. Paying
 * dues is not a capability §29 sells any tier of, so the member's routes carry
 * no `@Requires()` and are waived `universal` in
 * `test/requires-sweep.e2e.test.ts`; `DuesMemberService` asks the flag itself,
 * in the member's own context.
 *
 * **`permission.group.dues`** is the group-scoped half: only the Primary
 * Organizer holds it, because the money is paid into their account (PRD §12
 * q1027). A refusal is the guard's 403, which names nothing.
 *
 * ## Order matters
 *
 * The organizer's routes sit under a **`manage/` segment**, so no literal path
 * is shadowed by a parameterised one (P54, P82b).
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
  DuesRefundInputSchema,
  DuesWaiveInputSchema,
  GroupDuesPlanInputSchema,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { WithGroupContext } from '../group/organizer-context.guard.js';
import {
  DuesChargeParamDto,
  DuesGroupParamDto,
  DuesMemberParamDto,
  DuesPaymentResponse,
  DuesPlanRulesResponse,
  DuesRefundDto,
  DuesWaiveDto,
  GroupDuesPlanDto,
  GroupDuesPlanResponse,
  GroupDuesSummaryResponse,
  GroupDuesViewResponse,
  MemberDuesResponse,
} from './dto/dues.dto.js';
import { actorOf, parse, type ActorRequest } from './rsvp.controller.js';
import { translateRsvpError } from './rsvp-errors.js';
import { DuesMemberService } from './dues/dues-member.service.js';
import { DuesOrganizerService } from './dues/dues-organizer.service.js';

const MANAGE = 'permission.group.dues';
const AT_GROUP = { scopeParam: 'groupId' } as const;

@ApiTags('groups')
@ApiBearerAuth()
@Controller({ path: 'groups/:groupId/dues', version: '1' })
export class GroupDuesController {
  constructor(private readonly members: DuesMemberService) {}

  @Get()
  @ApiOperation({
    summary: 'A group’s dues plan, and your own dues to it (RSVP-5).',
    description:
      'Settles a first payment still being decided on the way, so a lost webhook costs a refresh.',
  })
  @ApiOkResponse({ type: GroupDuesViewResponse })
  @ApiNotFoundResponse({ description: 'No such group.' })
  async view(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DuesGroupParamDto,
  ): Promise<GroupDuesViewResponse> {
    return translateRsvpError(async () =>
      this.members.view(actorOf(principal, request), params.groupId),
    );
  }

  @Post('subscribe')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Start paying dues to a group, or resume dues set to cancel (RSVP-5).',
    description:
      'A first-time member of a plan with a trial starts it and is charged nothing until it ends. ' +
      'Anybody else is charged the first period now, on their saved card; `clientSecret` is present ' +
      'when the card asks them to confirm (3-D Secure). Renewals use the same saved card.',
  })
  @ApiOkResponse({ type: DuesPaymentResponse })
  @ApiConflictResponse({
    description: 'Not a member, already paying, no saved card, dues off, or payouts not set up.',
  })
  async subscribe(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DuesGroupParamDto,
  ): Promise<DuesPaymentResponse> {
    return translateRsvpError(async () =>
      this.members.subscribe(actorOf(principal, request), params.groupId),
    );
  }

  @Post('pay')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Pay an unpaid period by hand (RSVP-5).',
    description:
      'The period being retried for a member whose renewal was declined. A member whose dues ' +
      'lapsed starts a fresh period today rather than paying the stale one.',
  })
  @ApiOkResponse({ type: DuesPaymentResponse })
  @ApiConflictResponse({ description: 'Nothing is owed, or a payment is already being made.' })
  async pay(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DuesGroupParamDto,
  ): Promise<DuesPaymentResponse> {
    return translateRsvpError(async () =>
      this.members.pay(actorOf(principal, request), params.groupId),
    );
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Stop paying dues (RSVP-5).',
    description:
      'Paid-up dues end with the period paid for; dues that owe end now and the unpaid period is ' +
      'dropped. Nothing is refunded by cancelling.',
  })
  @ApiOkResponse({ type: MemberDuesResponse })
  @ApiConflictResponse({ description: 'You do not pay dues to this group.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DuesGroupParamDto,
  ): Promise<MemberDuesResponse> {
    return translateRsvpError(async () =>
      this.members.cancel(actorOf(principal, request), params.groupId),
    );
  }
}

/**
 * The organizer's dues, under a `manage/` segment of its own (P54, P82b).
 */
@ApiTags('groups')
@ApiBearerAuth()
@WithGroupContext()
@Controller({ path: 'groups/:groupId/dues/manage', version: '1' })
export class GroupDuesManageController {
  constructor(private readonly organizers: DuesOrganizerService) {}

  @Get()
  @RequiresPermission(MANAGE, AT_GROUP)
  @ApiOperation({
    summary: 'The group’s dues: plan, members paid and unpaid, every payment, payouts.',
    description:
      'The dues half of §28’s organizer Money page. Tickets, settlements and donations are each ' +
      'answered by their own owner.',
  })
  @ApiOkResponse({ type: GroupDuesSummaryResponse })
  async summary(@Param() params: DuesGroupParamDto): Promise<GroupDuesSummaryResponse> {
    return translateRsvpError(async () => this.organizers.summary(params.groupId));
  }

  @Get('rules')
  @RequiresPermission(MANAGE, AT_GROUP)
  @ApiOperation({
    summary: 'What the plan write accepts here: intervals, longest trial, amount bounds, payouts.',
    description:
      'Resolved exactly as `PUT …/plan` resolves it (TASK-103d), so the organizer’s form offers ' +
      'only what the write takes. `amountLimits` is null when unset (no bound).',
  })
  @ApiOkResponse({ type: DuesPlanRulesResponse })
  async rules(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DuesGroupParamDto,
  ): Promise<DuesPlanRulesResponse> {
    return translateRsvpError(async () =>
      this.organizers.rules(actorOf(principal, request), params.groupId),
    );
  }

  @Put('plan')
  @Requires('group.dues')
  @RequiresPermission(MANAGE, AT_GROUP)
  @ApiOperation({
    summary: 'Set the group’s dues plan: amount, interval, trial (RSVP-5).',
    description:
      'A price or interval change applies from each member’s next renewal. The currency cannot ' +
      'change while anybody is paying. Needs a payouts-enabled account.',
  })
  @ApiOkResponse({ type: GroupDuesPlanResponse })
  @ApiConflictResponse({ description: 'Payouts are not set up, or the currency is in use.' })
  async putPlan(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DuesGroupParamDto,
    @Body() body: GroupDuesPlanDto,
  ): Promise<GroupDuesPlanResponse> {
    // A plain object of the fields sent: class-transformer gives a DTO an own
    // `undefined` for every optional field, which a `.strict()` parse refuses.
    const input = parse(GroupDuesPlanInputSchema, {
      amountMinor: body.amountMinor,
      currency: body.currency,
      interval: body.interval,
      ...(body.trialDays === undefined ? {} : { trialDays: body.trialDays }),
    });
    return translateRsvpError(async () =>
      this.organizers.putPlan(actorOf(principal, request), params.groupId, input),
    );
  }

  @Delete('plan')
  @Requires('group.dues')
  @RequiresPermission(MANAGE, AT_GROUP)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Stop taking dues (RSVP-5).',
    description:
      'No new members; every paid-up member’s dues end with the period paid for, and dues that ' +
      'owe end now.',
  })
  @ApiNoContentResponse({ description: 'Retired.' })
  async retirePlan(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DuesGroupParamDto,
  ): Promise<void> {
    await translateRsvpError(async () =>
      this.organizers.retirePlan(actorOf(principal, request), params.groupId),
    );
  }

  @Post('members/:duesId/waive')
  @Requires('group.dues')
  @RequiresPermission(MANAGE, AT_GROUP)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Waive a member’s dues for a period (RSVP-5).',
    description:
      'The unpaid period if there is one — the member is then paid up through it — otherwise the ' +
      'next period, before it is charged. The note stays with the organizer.',
  })
  @ApiNoContentResponse({ description: 'Waived.' })
  @ApiConflictResponse({ description: 'Nothing to waive, or a payment is being made.' })
  async waive(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DuesMemberParamDto,
    @Body() body: DuesWaiveDto,
  ): Promise<void> {
    const input = parse(DuesWaiveInputSchema, { note: body.note });
    await translateRsvpError(async () =>
      this.organizers.waive(actorOf(principal, request), params.groupId, params.duesId, input.note),
    );
  }

  @Post('charges/:chargeId/refund')
  @Requires('group.dues')
  @RequiresPermission(MANAGE, AT_GROUP)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Refund a dues payment (RSVP-5).',
    description:
      'Only while it has not been paid out (`dues.payout_delay_hours` is the window). The dues ' +
      'fee goes back too while `dues.fee_refundable` says so.',
  })
  @ApiNoContentResponse({ description: 'Refunded.' })
  @ApiConflictResponse({ description: 'Already paid out, or never paid.' })
  async refund(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DuesChargeParamDto,
    @Body() body: DuesRefundDto,
  ): Promise<void> {
    const input = parse(DuesRefundInputSchema, { reason: body.reason });
    await translateRsvpError(async () =>
      this.organizers.refund(
        actorOf(principal, request),
        params.groupId,
        params.chargeId,
        input.reason,
      ),
    );
  }
}

@ApiTags('groups')
@ApiBearerAuth()
@Controller({ path: 'me/dues', version: '1' })
export class MeDuesController {
  constructor(private readonly members: DuesMemberService) {}

  @Get()
  @ApiOperation({ summary: 'Every group you pay, or have paid, membership dues to.' })
  @ApiOkResponse({ type: [MemberDuesResponse] })
  async mine(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<MemberDuesResponse[]> {
    return this.members.mine(actorOf(principal, request));
  }
}
