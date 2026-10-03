/**
 * Membership dues — `RSVP-5` (P103a · TASK-103a; feature map §14 row 7, §28 row 4,
 * §29 "dues", §37 `member_dues`, §39 "ticket & dues fees"; PDD §4 `rsvp`, §13;
 * ADR-150).
 *
 * > "Membership dues: amount, frequency, trial, renewals, paid/unpaid, waive,
 * > refund, reminders, failed payments | Pay | Configure | Entitlement,
 * > min/max, intervals, retry settings"
 *
 * ## Three rows, three machines
 *
 * - A group's **plan** (`group_dues_plans`): what membership costs, how often,
 *   and how long a first-time member's trial lasts. One per group.
 * - A member's **dues** (`member_dues`): where that person stands —
 *   {@link MEMBER_DUES_STATUSES} — with the period they have paid through and
 *   the instant the next thing is due.
 * - One **charge** per billed period (`member_dues_charges`): what was owed for
 *   it, every attempt to collect it, and whether the organizer has been paid.
 *   `UNIQUE (dues_id, period_start)` is what makes a renewal job and the sweep
 *   racing each other charge one period once.
 *
 * ## What is arithmetic here, and what is not
 *
 * Everything a member and an organizer must agree on is a pure function here:
 * where a period ends ({@link duesPeriodEnd} — calendar months, clamped, anchored
 * on a day so a 31st does not drift to the 28th for ever), when a declined card
 * is tried again ({@link duesRetryAt}), when a renewal is reminded
 * ({@link duesNextReminderAt}) and what a period costs ({@link duesChargeTotal}).
 * The **fee** is not: it resolves through `fee_schedule` (`dues_fee`) and arrives
 * as a resolved number, for the reason `tickets.ts` gives.
 */

import { z } from 'zod';

import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Intervals and periods
 * ---------------------------------------------------------------------------
 */

/**
 * How often dues renew. §14 says "frequency" and §38's Super Admin column
 * "intervals"; which of these an organizer may pick is `dues.intervals`.
 */
export const DUES_INTERVALS = ['month', 'quarter', 'year'] as const;
export const DuesIntervalSchema = z.enum(DUES_INTERVALS);
export type DuesInterval = z.infer<typeof DuesIntervalSchema>;

/** Calendar months per interval. */
export const DUES_INTERVAL_MONTHS: Readonly<Record<DuesInterval, number>> = {
  month: 1,
  quarter: 3,
  year: 12,
};

/** The day-of-month a dues cycle is anchored on, in UTC (1–31). */
export function duesAnchorDay(instant: Date): number {
  return instant.getUTCDate();
}

/**
 * Where a period that starts at `start` ends.
 *
 * Calendar months in UTC, landing on `anchorDay` or the month's last day when
 * the month is shorter: a cycle anchored on the 31st renews on 28 February and
 * then on 31 March, rather than drifting to the 28th for ever after — the drift
 * a "start + one month" rule produces and nobody notices until a year of it.
 * The time of day is the start's.
 */
export function duesPeriodEnd(start: Date, interval: DuesInterval, anchorDay: number): Date {
  const months = DUES_INTERVAL_MONTHS[interval];
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(Math.max(1, Math.trunc(anchorDay)), lastDay);
  return new Date(
    Date.UTC(
      year,
      month,
      day,
      start.getUTCHours(),
      start.getUTCMinutes(),
      start.getUTCSeconds(),
      start.getUTCMilliseconds(),
    ),
  );
}

/**
 * When a declined renewal is tried again.
 *
 * `failures` is how many attempts at this period have failed so far (1 after
 * the first decline). The n-th retry is `scheduleHours[n-1]` hours after the
 * period fell **due** — offsets from one instant, the
 * `settlement.retry_schedule_hours` reading, so a slow job does not push every
 * later retry back with it. `null` once the schedule is spent: the period has
 * lapsed unpaid.
 */
export function duesRetryAt(
  dueAt: Date,
  failures: number,
  scheduleHours: readonly number[],
): Date | null {
  if (failures < 1) return dueAt;
  const offset = scheduleHours[failures - 1];
  if (offset === undefined) return null;
  return new Date(dueAt.getTime() + offset * 3_600_000);
}

/** How many attempts a period gets: the renewal itself and one per retry. */
export function duesMaxAttempts(scheduleHours: readonly number[]): number {
  return scheduleHours.length + 1;
}

/**
 * The next renewal reminder still to send: the earliest instant
 * `reminderHours` before `dueAt` that is after `after`. `null` when none is.
 */
export function duesNextReminderAt(
  dueAt: Date,
  reminderHours: readonly number[],
  after: Date,
): Date | null {
  const candidates = reminderHours
    .map((hours) => new Date(dueAt.getTime() - hours * 3_600_000))
    .filter((at) => at.getTime() > after.getTime() && at.getTime() < dueAt.getTime())
    .toSorted((a, b) => a.getTime() - b.getTime());
  return candidates[0] ?? null;
}

/** An ascending list of whole hours, each within a year — the `dues.*_hours` rows' shape. */
export const DuesHoursSchema = z
  .array(
    z
      .int()
      .min(1)
      .max(24 * 366),
  )
  .max(10)
  .refine((hours) => hours.every((hour, index) => index === 0 || hour > (hours[index - 1] ?? 0)), {
    message: 'Hours must be ascending.',
  });

/** What one period costs the member: the dues, plus the `dues_fee` on top. */
export function duesChargeTotal(amountMinor: number, feeMinor: number): number {
  return amountMinor + feeMinor;
}

/*
 * ---------------------------------------------------------------------------
 * The plan
 * ---------------------------------------------------------------------------
 */

/**
 * `group_dues_plans.status`. `retired` stops new members joining and ends every
 * member's dues at the end of the period they have paid for — switching a
 * capability off stops new work rather than stranding anybody (the P85d rule).
 */
export const GROUP_DUES_PLAN_STATUSES = ['active', 'retired'] as const;
export const GroupDuesPlanStatusSchema = z.enum(GROUP_DUES_PLAN_STATUSES);
export type GroupDuesPlanStatus = z.infer<typeof GroupDuesPlanStatusSchema>;

/** The most trial days the schema accepts; `dues.trial_max_days` narrows it. */
export const DUES_TRIAL_DAYS_CEILING = 365;

export const GroupDuesPlanInputSchema = z
  .object({
    amountMinor: z.int().min(1),
    currency: CurrencyCodeSchema,
    interval: DuesIntervalSchema,
    trialDays: z.int().min(0).max(DUES_TRIAL_DAYS_CEILING).default(0),
  })
  .strict();
export type GroupDuesPlanInput = z.infer<typeof GroupDuesPlanInputSchema>;

export const GroupDuesPlanSchema = z
  .object({
    groupId: IdSchema,
    status: GroupDuesPlanStatusSchema,
    amountMinor: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    interval: DuesIntervalSchema,
    trialDays: z.int().min(0),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type GroupDuesPlan = z.infer<typeof GroupDuesPlanSchema>;

/*
 * ---------------------------------------------------------------------------
 * A member's dues
 * ---------------------------------------------------------------------------
 */

/**
 * `member_dues.status`.
 *
 * - `pending` — the first period's payment is in flight. Nothing is owed yet
 *   that has not been asked for.
 * - `trialing` — a first-time member inside the plan's trial. Charged at its end.
 * - `active` — paid (or waived) through `currentPeriodEnd`.
 * - `past_due` — a renewal was declined and is being retried on
 *   `dues.retry_schedule_hours`.
 * - `lapsed` — every retry failed. The period is **unpaid**; the member can still
 *   pay it by hand, or an organizer can waive it. Lapsing does **not** remove
 *   anybody from the group (PRD §12 q1024).
 * - `cancelled` — over. The member cancelled, left the group, or the plan was
 *   retired. Joining again re-opens the same row without a second trial.
 */
export const MEMBER_DUES_STATUSES = [
  'pending',
  'trialing',
  'active',
  'past_due',
  'lapsed',
  'cancelled',
] as const;
export const MemberDuesStatusSchema = z.enum(MEMBER_DUES_STATUSES);
export type MemberDuesStatus = z.infer<typeof MemberDuesStatusSchema>;

/** A member's dues status in words (the web's English). */
export const MEMBER_DUES_STATUS_LABELS: Readonly<Record<MemberDuesStatus, string>> = {
  pending: 'payment pending',
  trialing: 'free trial',
  active: 'paid',
  past_due: 'payment failed — retrying',
  lapsed: 'unpaid',
  cancelled: 'cancelled',
};

/**
 * Every allowed move, in full. `active → active` is not one: a renewal advances
 * the period without changing the status, so it writes no transition row.
 */
export const MEMBER_DUES_TRANSITIONS: Readonly<
  Record<MemberDuesStatus, readonly MemberDuesStatus[]>
> = {
  pending: ['active', 'cancelled'],
  trialing: ['active', 'past_due', 'cancelled'],
  active: ['past_due', 'cancelled'],
  past_due: ['active', 'lapsed', 'cancelled'],
  lapsed: ['active', 'cancelled'],
  cancelled: ['pending', 'trialing'],
};

export function canTransitionMemberDues(from: MemberDuesStatus, to: MemberDuesStatus): boolean {
  return MEMBER_DUES_TRANSITIONS[from].includes(to);
}

/** The statuses a cycle is still running in — the ones the sweep looks at. */
export const LIVE_MEMBER_DUES_STATUSES: readonly MemberDuesStatus[] = [
  'pending',
  'trialing',
  'active',
  'past_due',
  'lapsed',
];

/** "Paid" in §14's sense: the member owes nothing for the period they are in. */
export const PAID_UP_MEMBER_DUES_STATUSES: readonly MemberDuesStatus[] = ['trialing', 'active'];

/*
 * ---------------------------------------------------------------------------
 * Charges
 * ---------------------------------------------------------------------------
 */

/**
 * `member_dues_charges.status` — one billed period.
 *
 * - `open` — owed and not yet collected. Attempts are made against it; it stays
 *   open through a lapse, because "unpaid" is exactly what it is.
 * - `paid` — collected. Paid out to the organizer after `dues.payout_delay_hours`.
 * - `waived` — an organizer forgave it. Nothing was collected and nothing is owed.
 * - `void` — no longer owed: the member's dues ended before it was paid.
 *   Terminal: money that still arrives for it (an attempt in flight when the
 *   member left) is refunded automatically rather than reviving it, because
 *   the person it would bill is no longer paying dues.
 * - `refunded` — the money went back. Terminal.
 * - `disputed` — the card network opened a dispute; the payout is held.
 * - `charged_back` — the dispute was lost; the money is gone.
 */
export const DUES_CHARGE_STATUSES = [
  'open',
  'paid',
  'waived',
  'void',
  'refunded',
  'disputed',
  'charged_back',
] as const;
export const DuesChargeStatusSchema = z.enum(DUES_CHARGE_STATUSES);
export type DuesChargeStatus = z.infer<typeof DuesChargeStatusSchema>;

export const DUES_CHARGE_TRANSITIONS: Readonly<
  Record<DuesChargeStatus, readonly DuesChargeStatus[]>
> = {
  open: ['paid', 'waived', 'void'],
  paid: ['refunded', 'disputed'],
  waived: [],
  void: [],
  refunded: [],
  disputed: ['paid', 'charged_back'],
  charged_back: [],
};

export function canTransitionDuesCharge(from: DuesChargeStatus, to: DuesChargeStatus): boolean {
  return DUES_CHARGE_TRANSITIONS[from].includes(to);
}

/** The statuses whose money has arrived and has not gone back. */
export const COLLECTED_DUES_CHARGE_STATUSES: readonly DuesChargeStatus[] = ['paid', 'disputed'];

/** Whether the organizer has been paid one charge. */
export const DUES_PAYOUT_STATUSES = ['none', 'pending', 'paid', 'failed'] as const;
export const DuesPayoutStatusSchema = z.enum(DUES_PAYOUT_STATUSES);
export type DuesPayoutStatus = z.infer<typeof DuesPayoutStatusSchema>;

/** What the append-only `member_dues_transitions` log is about. */
export const DUES_TRANSITION_SUBJECTS = ['dues', 'charge'] as const;
export type DuesTransitionSubject = (typeof DUES_TRANSITION_SUBJECTS)[number];

/**
 * Every status the log can name, either subject's — one catalogue so the log's
 * CHECK stays the plain `IN (${list(…)})` form `check-catalogues.test.ts` reads.
 */
export const DUES_TRANSITION_STATUSES = [
  ...MEMBER_DUES_STATUSES,
  ...DUES_CHARGE_STATUSES.filter(
    (status) => !(MEMBER_DUES_STATUSES as readonly string[]).includes(status),
  ),
] as const;

/** Who moved a member's dues or a charge. */
export const DUES_TRANSITION_ACTORS = [
  'member',
  'organizer',
  'admin',
  'system',
  'provider',
] as const;
export type DuesTransitionActor = (typeof DUES_TRANSITION_ACTORS)[number];

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

export const DuesChargeSchema = z
  .object({
    id: IdSchema,
    status: DuesChargeStatusSchema,
    periodStart: IsoDateTimeSchema,
    periodEnd: IsoDateTimeSchema,
    currency: CurrencyCodeSchema,
    amountMinor: MinorUnitsSchema,
    /** The `dues_fee` JEIGER charged on top. Not the organizer's money. */
    feeMinor: MinorUnitsSchema,
    totalMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    attempts: z.int().min(0),
    nextRetryAt: IsoDateTimeSchema.nullable(),
    paidAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type DuesCharge = z.infer<typeof DuesChargeSchema>;

/** One member's own view of their dues to one group. */
export const MemberDuesSchema = z
  .object({
    id: IdSchema,
    groupId: IdSchema,
    status: MemberDuesStatusSchema,
    interval: DuesIntervalSchema,
    currency: CurrencyCodeSchema,
    feeExempt: z.boolean(),
    currentPeriodStart: IsoDateTimeSchema.nullable(),
    currentPeriodEnd: IsoDateTimeSchema.nullable(),
    trialEndsAt: IsoDateTimeSchema.nullable(),
    /** When the next renewal (or retry) is due; `null` when nothing is scheduled. */
    nextChargeAt: IsoDateTimeSchema.nullable(),
    cancelAtPeriodEnd: z.boolean(),
    /** The period still owed, while there is one. */
    openCharge: DuesChargeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type MemberDues = z.infer<typeof MemberDuesSchema>;

/**
 * What one period costs **this caller** today: the plan's amount, the
 * `dues_fee` on top as `fee_schedule` resolves it for them, and the total their
 * card is charged (TASK-103c). Joining charges the first period at once, so the
 * page must show this before the press — nobody is charged more than the page
 * showed them. An exempt member's fee is not resolved at all (q651), so
 * `feeExempt` says why the fee is nought. A renewal is priced again when it
 * falls due, so a fee change reaches it then (q1026's rule for the amount).
 */
export const DuesPriceSchema = z
  .object({
    currency: CurrencyCodeSchema,
    amountMinor: MinorUnitsSchema,
    feeMinor: MinorUnitsSchema,
    totalMinor: MinorUnitsSchema,
    feeExempt: z.boolean(),
  })
  .strict();
export type DuesPrice = z.infer<typeof DuesPriceSchema>;

/** `GET /groups/:groupId/dues`: the plan, and the caller's own dues if they have any. */
export const GroupDuesViewSchema = z
  .object({
    plan: GroupDuesPlanSchema.nullable(),
    mine: MemberDuesSchema.nullable(),
    /** Whether the caller would get a trial if they joined now. */
    trialAvailable: z.boolean(),
    /** One period's price for the caller; `null` with no live plan, or when it cannot be priced. */
    price: DuesPriceSchema.nullable(),
  })
  .strict();
export type GroupDuesView = z.infer<typeof GroupDuesViewSchema>;

/** What subscribing or paying answers: the dues, and what the browser needs to confirm. */
export const DuesPaymentResultSchema = z
  .object({
    dues: MemberDuesSchema,
    transactionId: IdSchema.nullable(),
    /** Present when the card needs the person (3-D Secure) to finish the payment. */
    clientSecret: z.string().nullable(),
  })
  .strict();
export type DuesPaymentResult = z.infer<typeof DuesPaymentResultSchema>;

export const DuesWaiveInputSchema = z.object({ note: z.string().trim().min(1).max(500) }).strict();
export type DuesWaiveInput = z.infer<typeof DuesWaiveInputSchema>;

export const DuesRefundInputSchema = z
  .object({ reason: z.string().trim().min(1).max(200) })
  .strict();
export type DuesRefundInput = z.infer<typeof DuesRefundInputSchema>;

/** One member's line on the organizer's dues page. No card, no address. */
export const GroupDuesMemberRowSchema = z
  .object({
    duesId: IdSchema,
    userId: IdSchema.nullable(),
    memberName: z.string().nullable(),
    status: MemberDuesStatusSchema,
    paidThrough: IsoDateTimeSchema.nullable(),
    nextChargeAt: IsoDateTimeSchema.nullable(),
    cancelAtPeriodEnd: z.boolean(),
    /** What is owed and not collected, across every open charge. */
    unpaidMinor: MinorUnitsSchema,
    openChargeId: IdSchema.nullable(),
  })
  .strict();
export type GroupDuesMemberRow = z.infer<typeof GroupDuesMemberRowSchema>;

/**
 * §28 row 4's organizer Money page, dues half. Tickets are P86b's, settlements
 * P77's and donations P103b's — each owner answers its own figures.
 */
export const GroupDuesSummarySchema = z
  .object({
    groupId: IdSchema,
    plan: GroupDuesPlanSchema.nullable(),
    currency: CurrencyCodeSchema.nullable(),
    /** Dues collected (face value), after refunds. Not the `dues_fee`. */
    collectedMinor: MinorUnitsSchema,
    /** `dues_fee` JEIGER took from members. */
    feeMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    unpaidMinor: MinorUnitsSchema,
    paidOutMinor: MinorUnitsSchema,
    /** Collected and not yet transferred to the organizer. */
    awaitingPayoutMinor: MinorUnitsSchema,
    counts: z.record(MemberDuesStatusSchema, z.int().min(0)),
    members: z.array(GroupDuesMemberRowSchema),
    charges: z.array(
      DuesChargeSchema.extend({
        duesId: IdSchema,
        memberName: z.string().nullable(),
        payoutStatus: DuesPayoutStatusSchema,
        payoutDueAt: IsoDateTimeSchema.nullable(),
        paidOutAt: IsoDateTimeSchema.nullable(),
      }).strict(),
    ),
  })
  .strict();
export type GroupDuesSummary = z.infer<typeof GroupDuesSummarySchema>;

/**
 * `GET /groups/:groupId/dues/manage/rules` (TASK-103d): what the plan write
 * accepts **for this organizer**, resolved exactly as `putPlan` resolves it —
 * the intervals and trial length offered (`dues.intervals`,
 * `dues.trial_max_days`), the amount bounds (`null`: unset, no bound, q1029),
 * and whether the money has somewhere to go (`payoutsReady`: the Primary
 * Organizer's payable Connect account, without which `putPlan` refuses with
 * `payouts_unavailable`). A form drawn from the wire ceilings would offer what
 * the write refuses.
 */
export const DuesPlanRulesSchema = z
  .object({
    intervals: z.array(DuesIntervalSchema),
    trialMaxDays: z.int().min(0),
    amountLimits: z
      .object({ minMinor: MinorUnitsSchema, maxMinor: MinorUnitsSchema })
      .strict()
      .nullable(),
    payoutsReady: z.boolean(),
  })
  .strict();
export type DuesPlanRules = z.infer<typeof DuesPlanRulesSchema>;

/** §40's Money ▸ Tickets/Dues/Donations, dues half. Read-only. */
export const AdminDuesChargeSchema = z
  .object({
    id: IdSchema,
    duesId: IdSchema,
    groupId: IdSchema,
    payerUserId: IdSchema.nullable(),
    payeeUserId: IdSchema.nullable(),
    status: DuesChargeStatusSchema,
    periodStart: IsoDateTimeSchema,
    periodEnd: IsoDateTimeSchema,
    currency: CurrencyCodeSchema,
    amountMinor: MinorUnitsSchema,
    feeMinor: MinorUnitsSchema,
    totalMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    attempts: z.int().min(0),
    transactionId: IdSchema.nullable(),
    payoutStatus: DuesPayoutStatusSchema,
    paidAt: IsoDateTimeSchema.nullable(),
    paidOutAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminDuesCharge = z.infer<typeof AdminDuesChargeSchema>;

export const AdminDuesChargeListSchema = z
  .object({ items: z.array(AdminDuesChargeSchema), total: z.int().min(0) })
  .strict();
export type AdminDuesChargeList = z.infer<typeof AdminDuesChargeListSchema>;

/*
 * ---------------------------------------------------------------------------
 * What a member's screen offers (TASK-103c)
 * ---------------------------------------------------------------------------
 */

/**
 * The member's controls on a group's dues, as the web and the phone draw them.
 *
 * - `join` — a live plan and no running dues: none yet, or a cycle that ended.
 * - `resume` — a running cycle set to end with its period: subscribing again
 *   simply carries it on (`DuesMemberService.subscribe`).
 * - `pay` — a period is owed and being retried (`past_due`) or was left unpaid
 *   (`lapsed`); paying a lapsed one starts a fresh period today (q1030).
 * - `cancel` — a running cycle not already set to end.
 */
export const MEMBER_DUES_ACTIONS = ['join', 'resume', 'pay', 'cancel'] as const;
export type MemberDuesAction = (typeof MEMBER_DUES_ACTIONS)[number];

/** The statuses a member pays by hand — the ones that owe a period nobody is collecting now. */
const PAYABLE_BY_HAND: ReadonlySet<MemberDuesStatus> = new Set(['past_due', 'lapsed']);

/**
 * Which of {@link MEMBER_DUES_ACTIONS} the caller may take. Drawn from
 * {@link MEMBER_DUES_TRANSITIONS} — the table the service asks under its row
 * lock — so a control appears exactly where the press would be taken (the P81b
 * rule). Paying, joining and resuming need a live plan; cancelling does not,
 * because a switch turned off must never strand somebody who is paying.
 */
export function memberDuesActions(
  view: Pick<GroupDuesView, 'plan' | 'mine'>,
): readonly MemberDuesAction[] {
  const { plan, mine } = view;
  const live = plan?.status === 'active';
  const running = mine !== null && LIVE_MEMBER_DUES_STATUSES.includes(mine.status);
  const actions: MemberDuesAction[] = [];
  if (live && (mine === null || canTransitionMemberDues(mine.status, 'pending'))) {
    actions.push('join');
  }
  if (live && running && mine.cancelAtPeriodEnd) actions.push('resume');
  if (
    live &&
    running &&
    mine.openCharge !== null &&
    PAYABLE_BY_HAND.has(mine.status) &&
    canTransitionMemberDues(mine.status, 'active')
  ) {
    actions.push('pay');
  }
  if (running && !mine.cancelAtPeriodEnd && canTransitionMemberDues(mine.status, 'cancelled')) {
    actions.push('cancel');
  }
  return actions;
}

/*
 * ---------------------------------------------------------------------------
 * What the organizer's page offers (TASK-103d)
 * ---------------------------------------------------------------------------
 */

/**
 * What waiving does for one member, or `null` when the API would refuse it —
 * `DuesOrganizerService.waive`'s rule, read from the summary row:
 *
 * - `owed` — a period is open (owed, or being retried): it is waived and the
 *   member is paid up through it.
 * - `next` — nothing is owed and the member is paid up (`trialing`, `active`):
 *   the next renewal is waived in advance.
 *
 * A `pending` member's open period is the first payment, which is in flight by
 * definition (`dues_payment_in_flight`), so it offers nothing; a cancelled one
 * is not paying dues at all.
 */
export type DuesWaiveKind = 'owed' | 'next';

export function duesWaiveKind(
  row: Pick<GroupDuesMemberRow, 'status' | 'openChargeId'>,
): DuesWaiveKind | null {
  if (row.status === 'pending' || !LIVE_MEMBER_DUES_STATUSES.includes(row.status)) return null;
  if (row.openChargeId !== null) return 'owed';
  return PAID_UP_MEMBER_DUES_STATUSES.includes(row.status) ? 'next' : null;
}

/**
 * Whether the organizer may refund one period: it was paid (the
 * {@link DUES_CHARGE_TRANSITIONS} move to `refunded`) and has **not been paid
 * out** — after the transfer the money is the organizer's (PRD §12 q1025). The
 * `failed` payout is refundable because nothing moved. The service asks the
 * same two things under its row lock.
 */
export function duesChargeRefundable(
  charge: Pick<DuesCharge, 'status'> & { readonly payoutStatus: DuesPayoutStatus },
): boolean {
  return (
    canTransitionDuesCharge(charge.status, 'refunded') &&
    (charge.payoutStatus === 'none' || charge.payoutStatus === 'failed')
  );
}

/** The deep link every dues notice carries: the group's page. */
export const DUES_DEEP_LINK_TEMPLATE = '/groups/{{groupSlug}}';

/**
 * The refusal codes dues answer with, folded into `RSVP_ERROR_CODES`. The
 * ticket codes they share (`payments_unavailable`, `payouts_unavailable`,
 * `currency_mismatch`, `price_out_of_range`) are not repeated.
 */
export const DUES_ERROR_CODES = [
  'dues_unavailable',
  'dues_plan_not_found',
  'dues_not_member',
  'dues_already_subscribed',
  'dues_no_saved_method',
  'dues_not_subscribed',
  'dues_nothing_owed',
  'dues_payment_in_flight',
  'dues_charge_not_found',
  'dues_charge_not_refundable',
  'dues_interval_not_allowed',
  'dues_trial_too_long',
] as const;
export type DuesErrorCode = (typeof DUES_ERROR_CODES)[number];
