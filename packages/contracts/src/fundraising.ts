/**
 * Fundraising campaigns — `RSVP-5` (P103b · TASK-103b; feature map §14 row 6,
 * §28 row 4, §37 `fundraising`; PDD §4 `rsvp`, §13; ADR-151).
 *
 * > "Fundraising: campaign, goal, pledges, donor list, totals | Donate |
 * > Enable | Feature flag, provider integration"
 *
 * ## Three rows, three machines
 *
 * - A **campaign** (`event_fundraising_campaigns`): one per `fundraising` event
 *   — the goal, the currency and the deadline donations are taken until, and
 *   the organizer's one payout once it closes.
 * - A **donation** (`event_donations`): one card payment, through Stripe, on
 *   the donor's own page. The gift is the organizer's; the `donation_fee` on
 *   top is JEIGER's (PRD §12 q1035).
 * - A **pledge** (`event_pledges`): a promise to give, with no card and no
 *   money. It is kept by a donation that names it, and expires when the
 *   campaign closes (q1037).
 *
 * ## The totals are one function
 *
 * Every figure a donor, an organizer and an administrator see — raised, the
 * goal's share, donors, pledged — is {@link fundraisingTotals} over the rows,
 * and `FundraisingStore.totalsFor` is that function written in SQL. The two
 * are held to each other by the integration suite (TASK-103b's acceptance), so
 * a page can never disagree with the payout about what was raised. What counts:
 *
 * - **raised** is gifts whose money has arrived and not gone back —
 *   {@link COLLECTED_DONATION_STATUSES} — never the fee. A refunded donation is
 *   out of it, once; a disputed one is still in it until the network decides.
 * - **pledged** is open pledges only. A kept pledge is counted by its donation,
 *   so fulfilling one moves money from pledged to raised without counting it
 *   twice.
 * - **donors** is distinct people among collected donations; an anonymous donor
 *   is counted (anonymity hides a name, not a gift), and a donation whose donor
 *   was erased counts as its own donor.
 */

import { z } from 'zod';

import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';
import { currencyExponent } from './store-billing.js';

/*
 * ---------------------------------------------------------------------------
 * The campaign
 * ---------------------------------------------------------------------------
 */

/**
 * `event_fundraising_campaigns.status`.
 *
 * - `active` — taking donations and pledges until `deadline`.
 * - `closed` — the deadline passed or the organizer closed it early. Nothing new
 *   is taken; open pledges have expired; the payout is due
 *   `fundraising.payout_delay_hours` later.
 * - `cancelled` — the event was cancelled before the money was paid out. Every
 *   collected donation is refunded in full (q1039). Terminal.
 */
export const FUNDRAISING_CAMPAIGN_STATUSES = ['active', 'closed', 'cancelled'] as const;
export const FundraisingCampaignStatusSchema = z.enum(FUNDRAISING_CAMPAIGN_STATUSES);
export type FundraisingCampaignStatus = z.infer<typeof FundraisingCampaignStatusSchema>;

export const FUNDRAISING_CAMPAIGN_TRANSITIONS: Readonly<
  Record<FundraisingCampaignStatus, readonly FundraisingCampaignStatus[]>
> = {
  active: ['closed', 'cancelled'],
  // A closed campaign whose event is cancelled before the payout still refunds.
  closed: ['cancelled'],
  cancelled: [],
};

export function canTransitionFundraisingCampaign(
  from: FundraisingCampaignStatus,
  to: FundraisingCampaignStatus,
): boolean {
  return FUNDRAISING_CAMPAIGN_TRANSITIONS[from].includes(to);
}

/** Whether the organizer has been paid a campaign's gifts. */
export const FUNDRAISING_PAYOUT_STATUSES = ['none', 'pending', 'paid', 'failed'] as const;
export const FundraisingPayoutStatusSchema = z.enum(FUNDRAISING_PAYOUT_STATUSES);
export type FundraisingPayoutStatus = z.infer<typeof FundraisingPayoutStatusSchema>;

/**
 * Why a closed campaign's gifts are not moving yet — shown on the organizer's
 * page, because a figure nobody will be paid must say so (the P85e rule).
 */
export const FUNDRAISING_PAYOUT_BLOCKS = [
  'campaign_open',
  'no_payout_account',
  'donation_disputed',
  'payment_pending',
  'refund_in_flight',
  'nothing_owed',
] as const;
export type FundraisingPayoutBlock = (typeof FUNDRAISING_PAYOUT_BLOCKS)[number];

/** The longest campaign the schema accepts; `fundraising.max_duration_days` narrows it. */
export const FUNDRAISING_DURATION_DAYS_CEILING = 730;

export const FundraisingCampaignInputSchema = z
  .object({
    goalMinor: z.int().min(1),
    currency: CurrencyCodeSchema,
    deadline: IsoDateTimeSchema,
  })
  .strict();
export type FundraisingCampaignInput = z.infer<typeof FundraisingCampaignInputSchema>;

/*
 * ---------------------------------------------------------------------------
 * Donations
 * ---------------------------------------------------------------------------
 */

/**
 * `event_donations.status`.
 *
 * - `pending` — the payment is open; the donor is on the card screen.
 * - `paid` — the money arrived. Counted in raised.
 * - `failed` — declined, cancelled, or abandoned past
 *   `fundraising.checkout_expiry_minutes`. A payment that still settles later
 *   is **honoured** (`failed → paid`): there is no seat to give twice, and
 *   money taken and a gift not counted is the worse failure (the P86b rule).
 * - `refunded` — the money went back. Terminal.
 * - `disputed` — the card network opened a dispute; the payout is held.
 * - `charged_back` — the dispute was lost; the money is gone. Terminal.
 */
export const DONATION_STATUSES = [
  'pending',
  'paid',
  'failed',
  'refunded',
  'disputed',
  'charged_back',
] as const;
export const DonationStatusSchema = z.enum(DONATION_STATUSES);
export type DonationStatus = z.infer<typeof DonationStatusSchema>;

export const DONATION_TRANSITIONS: Readonly<Record<DonationStatus, readonly DonationStatus[]>> = {
  pending: ['paid', 'failed'],
  paid: ['refunded', 'disputed'],
  failed: ['paid'],
  refunded: [],
  disputed: ['paid', 'charged_back'],
  charged_back: [],
};

export function canTransitionDonation(from: DonationStatus, to: DonationStatus): boolean {
  return DONATION_TRANSITIONS[from].includes(to);
}

/** The statuses whose money has arrived and has not gone back — what "raised" sums. */
export const COLLECTED_DONATION_STATUSES: readonly DonationStatus[] = ['paid', 'disputed'];

/** What one donation costs the donor: the gift, plus the `donation_fee` on top. */
export function donationTotal(amountMinor: number, feeMinor: number): number {
  return amountMinor + feeMinor;
}

/*
 * ---------------------------------------------------------------------------
 * Pledges
 * ---------------------------------------------------------------------------
 */

/**
 * `event_pledges.status`.
 *
 * - `open` — promised and not yet given. Counted in pledged.
 * - `fulfilled` — a donation naming it was paid. Counted by that donation.
 * - `cancelled` — withdrawn by the pledger, or the campaign was cancelled.
 * - `expired` — the campaign closed with the pledge still open.
 */
export const PLEDGE_STATUSES = ['open', 'fulfilled', 'cancelled', 'expired'] as const;
export const PledgeStatusSchema = z.enum(PLEDGE_STATUSES);
export type PledgeStatus = z.infer<typeof PledgeStatusSchema>;

export const PLEDGE_TRANSITIONS: Readonly<Record<PledgeStatus, readonly PledgeStatus[]>> = {
  open: ['fulfilled', 'cancelled', 'expired'],
  fulfilled: [],
  cancelled: [],
  expired: [],
};

export function canTransitionPledge(from: PledgeStatus, to: PledgeStatus): boolean {
  return PLEDGE_TRANSITIONS[from].includes(to);
}

/**
 * When an open pledge is reminded: `hours` before the deadline, or never when
 * that instant is not after `now` — a pledge made inside the window is not
 * reminded the moment it is made.
 */
export function pledgeReminderAt(deadline: Date, hours: number, now: Date): Date | null {
  const at = new Date(deadline.getTime() - hours * 3_600_000);
  return at.getTime() > now.getTime() ? at : null;
}

/*
 * ---------------------------------------------------------------------------
 * The log
 * ---------------------------------------------------------------------------
 */

/** What the append-only `event_fundraising_transitions` log is about. */
export const FUNDRAISING_TRANSITION_SUBJECTS = ['campaign', 'donation', 'pledge'] as const;
export type FundraisingTransitionSubject = (typeof FUNDRAISING_TRANSITION_SUBJECTS)[number];

/** Every status the log can name, any subject's — one catalogue for one plain CHECK. */
export const FUNDRAISING_TRANSITION_STATUSES = [
  ...new Set<string>([...FUNDRAISING_CAMPAIGN_STATUSES, ...DONATION_STATUSES, ...PLEDGE_STATUSES]),
] as readonly string[];

/** Who moved a campaign, a donation or a pledge. */
export const FUNDRAISING_TRANSITION_ACTORS = [
  'donor',
  'organizer',
  'admin',
  'system',
  'provider',
] as const;
export type FundraisingTransitionActor = (typeof FUNDRAISING_TRANSITION_ACTORS)[number];

/*
 * ---------------------------------------------------------------------------
 * Totals — the acceptance function
 * ---------------------------------------------------------------------------
 */

/** The facts about one donation the totals read. */
export interface DonationTotalsRow {
  readonly status: DonationStatus;
  readonly amountMinor: number;
  readonly feeMinor: number;
  readonly refundedMinor: number;
  /** `null` once the donor's account is erased; such a donation is its own donor. */
  readonly donorUserId: string | null;
  readonly id: string;
}

/** The facts about one pledge the totals read. */
export interface PledgeTotalsRow {
  readonly status: PledgeStatus;
  readonly amountMinor: number;
}

/** What everybody may see about a campaign's money. */
export interface FundraisingTotals {
  readonly goalMinor: number;
  /** Gifts collected, net of refunds and chargebacks. Never the fee. */
  readonly raisedMinor: number;
  /** `max(0, goal − raised)`. */
  readonly remainingMinor: number;
  /** `floor(raised × 100 / goal)`; above 100 once the goal is passed. */
  readonly percent: number;
  readonly goalReached: boolean;
  readonly donorCount: number;
  readonly donationCount: number;
  /** Open pledges only: a kept pledge is counted by its donation. */
  readonly pledgedMinor: number;
  readonly pledgeCount: number;
}

/** The organizer's extra figures: what JEIGER took and what went back. */
export interface FundraisingMoneyTotals extends FundraisingTotals {
  readonly feeMinor: number;
  /** Money returned to donors, fee included where it was returned. */
  readonly refundedMinor: number;
  readonly chargedBackMinor: number;
  /** Gifts on payments still open. */
  readonly pendingMinor: number;
}

/**
 * The one definition of a campaign's figures (header). Pure: the store sums the
 * same columns in SQL and the integration suite holds the two equal.
 */
export function fundraisingTotals(
  goalMinor: number,
  donations: readonly DonationTotalsRow[],
  pledges: readonly PledgeTotalsRow[] = [],
): FundraisingMoneyTotals {
  let raisedMinor = 0;
  let feeMinor = 0;
  let refundedMinor = 0;
  let chargedBackMinor = 0;
  let pendingMinor = 0;
  let donationCount = 0;
  const donors = new Set<string>();
  for (const donation of donations) {
    if (COLLECTED_DONATION_STATUSES.includes(donation.status)) {
      raisedMinor += donation.amountMinor;
      feeMinor += donation.feeMinor;
      donationCount += 1;
      donors.add(donation.donorUserId ?? `donation:${donation.id}`);
    } else if (donation.status === 'refunded') {
      refundedMinor += donation.refundedMinor;
    } else if (donation.status === 'charged_back') {
      chargedBackMinor += donation.amountMinor + donation.feeMinor;
    } else if (donation.status === 'pending') {
      pendingMinor += donation.amountMinor;
    }
  }
  let pledgedMinor = 0;
  let pledgeCount = 0;
  for (const pledge of pledges) {
    if (pledge.status !== 'open') continue;
    pledgedMinor += pledge.amountMinor;
    pledgeCount += 1;
  }
  return {
    goalMinor,
    raisedMinor,
    remainingMinor: Math.max(0, goalMinor - raisedMinor),
    percent: goalMinor > 0 ? Math.floor((raisedMinor * 100) / goalMinor) : 0,
    goalReached: goalMinor > 0 && raisedMinor >= goalMinor,
    donorCount: donors.size,
    donationCount,
    pledgedMinor,
    pledgeCount,
    feeMinor,
    refundedMinor,
    chargedBackMinor,
    pendingMinor,
  };
}

/** The public half of {@link fundraisingTotals}: no fee, no refunds. */
export function publicFundraisingTotals(totals: FundraisingMoneyTotals): FundraisingTotals {
  return {
    goalMinor: totals.goalMinor,
    raisedMinor: totals.raisedMinor,
    remainingMinor: totals.remainingMinor,
    percent: totals.percent,
    goalReached: totals.goalReached,
    donorCount: totals.donorCount,
    donationCount: totals.donationCount,
    pledgedMinor: totals.pledgedMinor,
    pledgeCount: totals.pledgeCount,
  };
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

export const FundraisingTotalsSchema = z
  .object({
    goalMinor: MinorUnitsSchema,
    raisedMinor: MinorUnitsSchema,
    remainingMinor: MinorUnitsSchema,
    percent: z.int().min(0),
    goalReached: z.boolean(),
    donorCount: z.int().min(0),
    donationCount: z.int().min(0),
    pledgedMinor: MinorUnitsSchema,
    pledgeCount: z.int().min(0),
  })
  .strict();

export const FundraisingCampaignSchema = z
  .object({
    eventId: IdSchema,
    status: FundraisingCampaignStatusSchema,
    goalMinor: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    deadline: IsoDateTimeSchema,
    closedAt: IsoDateTimeSchema.nullable(),
    totals: FundraisingTotalsSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type FundraisingCampaign = z.infer<typeof FundraisingCampaignSchema>;

/**
 * One line of the public donor list. An anonymous donor's line has no name —
 * not for the public, not for the organizer (q1036). The amount is shown: it is
 * what the totals bar is made of.
 */
export const DonorListEntrySchema = z
  .object({
    displayName: z.string().nullable(),
    anonymous: z.boolean(),
    amountMinor: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    at: IsoDateTimeSchema,
  })
  .strict();
export type DonorListEntry = z.infer<typeof DonorListEntrySchema>;

export const DonorListSchema = z
  .object({ items: z.array(DonorListEntrySchema), total: z.int().min(0) })
  .strict();
export type DonorList = z.infer<typeof DonorListSchema>;

export const DonationInputSchema = z
  .object({
    amountMinor: z.int().min(1),
    anonymous: z.boolean().default(false),
    /** The caller's own open pledge this donation keeps. */
    pledgeId: IdSchema.optional(),
  })
  .strict();
export type DonationInput = z.infer<typeof DonationInputSchema>;

/** A donor's own view of one of their donations. */
export const DonationSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    status: DonationStatusSchema,
    currency: CurrencyCodeSchema,
    /** The gift — the organizer's money. */
    amountMinor: MinorUnitsSchema,
    /** The `donation_fee` JEIGER charged on top. */
    feeMinor: MinorUnitsSchema,
    totalMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    anonymous: z.boolean(),
    pledgeId: IdSchema.nullable(),
    paidAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type Donation = z.infer<typeof DonationSchema>;

export const DonationCheckoutResultSchema = z
  .object({
    donation: DonationSchema,
    transactionId: IdSchema.nullable(),
    /** The Stripe Elements client secret the donor's card is confirmed with. */
    clientSecret: z.string().nullable(),
  })
  .strict();
export type DonationCheckoutResult = z.infer<typeof DonationCheckoutResultSchema>;

export const PledgeInputSchema = z
  .object({
    amountMinor: z.int().min(1),
    anonymous: z.boolean().default(false),
  })
  .strict();
export type PledgeInput = z.infer<typeof PledgeInputSchema>;

export const PledgeSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    status: PledgeStatusSchema,
    currency: CurrencyCodeSchema,
    amountMinor: MinorUnitsSchema,
    anonymous: z.boolean(),
    fulfilledDonationId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type Pledge = z.infer<typeof PledgeSchema>;

/** `GET /events/:eventId/fundraising`: the campaign, and the caller's own part in it. */
export const FundraisingViewSchema = z
  .object({
    campaign: FundraisingCampaignSchema.nullable(),
    /** Whether the caller could donate now. `false` for a logged-out visitor. */
    canDonate: z.boolean(),
    mine: z
      .object({ donations: z.array(DonationSchema), pledge: PledgeSchema.nullable() })
      .strict()
      .nullable(),
  })
  .strict();
export type FundraisingView = z.infer<typeof FundraisingViewSchema>;

export const DonationRefundInputSchema = z
  .object({ reason: z.string().trim().min(1).max(200) })
  .strict();
export type DonationRefundInput = z.infer<typeof DonationRefundInputSchema>;

/** One donation on the organizer's page. An anonymous donor has no name here either. */
export const FundraisingDonationRowSchema = DonationSchema.omit({ pledgeId: true })
  .extend({ donorName: z.string().nullable() })
  .strict();
export type FundraisingDonationRow = z.infer<typeof FundraisingDonationRowSchema>;

export const FundraisingPledgeRowSchema = PledgeSchema.extend({
  pledgerName: z.string().nullable(),
}).strict();
export type FundraisingPledgeRow = z.infer<typeof FundraisingPledgeRowSchema>;

/**
 * §28 row 4's organizer Money page, donations half. Tickets are P86b's, dues
 * P103a's and settlements P77's — each owner answers its own figures.
 */
export const FundraisingSummarySchema = z
  .object({
    campaign: FundraisingCampaignSchema,
    /** `donation_fee` JEIGER took. Not the organizer's money. */
    feeMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    chargedBackMinor: MinorUnitsSchema,
    pendingMinor: MinorUnitsSchema,
    payout: z
      .object({
        status: FundraisingPayoutStatusSchema,
        dueAt: IsoDateTimeSchema.nullable(),
        paidOutAt: IsoDateTimeSchema.nullable(),
        amountMinor: MinorUnitsSchema.nullable(),
        blockedReason: z.enum(FUNDRAISING_PAYOUT_BLOCKS).nullable(),
      })
      .strict(),
    donations: z.array(FundraisingDonationRowSchema),
    pledges: z.array(FundraisingPledgeRowSchema),
  })
  .strict();
export type FundraisingSummary = z.infer<typeof FundraisingSummarySchema>;

/** §40's Money ▸ Tickets/Dues/Donations, donations half. Read-only; ids, never names. */
export const AdminDonationSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    donorUserId: IdSchema.nullable(),
    payeeUserId: IdSchema.nullable(),
    status: DonationStatusSchema,
    anonymous: z.boolean(),
    currency: CurrencyCodeSchema,
    amountMinor: MinorUnitsSchema,
    feeMinor: MinorUnitsSchema,
    totalMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    transactionId: IdSchema.nullable(),
    pledgeId: IdSchema.nullable(),
    paidAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminDonation = z.infer<typeof AdminDonationSchema>;

export const AdminDonationListSchema = z
  .object({ items: z.array(AdminDonationSchema), total: z.int().min(0) })
  .strict();
export type AdminDonationList = z.infer<typeof AdminDonationListSchema>;

/*
 * ---------------------------------------------------------------------------
 * What a donor's screen offers (TASK-103c)
 * ---------------------------------------------------------------------------
 */

/**
 * The donor's controls on a campaign, as the web and the phone draw them.
 *
 * - `donate` — give now, by card.
 * - `keepPledge` — give the amount of one's own open pledge, which the
 *   donation then names (q1037).
 * - `pledge` — promise to give, with no card; one open pledge per person.
 * - `withdrawPledge` — take back one's own open pledge.
 */
export const FUNDRAISING_DONOR_ACTIONS = [
  'donate',
  'keepPledge',
  'pledge',
  'withdrawPledge',
] as const;
export type FundraisingDonorAction = (typeof FUNDRAISING_DONOR_ACTIONS)[number];

/**
 * Which of {@link FUNDRAISING_DONOR_ACTIONS} the caller may take.
 *
 * Giving rides the API's own `canDonate` — signed in, the campaign taking gifts
 * and the `fundraising` flag on in the caller's context — and is judged again
 * against the **server's** `now`, because a page read a minute before the
 * deadline must not draw Donate after it. Withdrawing needs none of that: a
 * promise may always be taken back (the P85d rule: a switch turned off stops
 * new work, never a way out).
 */
export function fundraisingDonorActions(
  view: FundraisingView,
  now: Date,
): readonly FundraisingDonorAction[] {
  const { campaign, mine } = view;
  const open = mine?.pledge?.status === 'open' ? mine.pledge : null;
  const taking =
    view.canDonate &&
    campaign !== null &&
    canTransitionFundraisingCampaign(campaign.status, 'closed') &&
    Date.parse(campaign.deadline) > now.getTime();
  const actions: FundraisingDonorAction[] = [];
  if (taking) actions.push('donate');
  if (taking && open !== null && canTransitionPledge(open.status, 'fulfilled')) {
    actions.push('keepPledge');
  }
  if (taking && open === null) actions.push('pledge');
  if (open !== null && canTransitionPledge(open.status, 'cancelled'))
    actions.push('withdrawPledge');
  return actions;
}

/**
 * A gift typed in the campaign's currency ("25", "25.50", "25,50") as integer
 * minor units, or `null` for anything else (TASK-103c). String arithmetic on
 * the digits, never a float; no more decimals than the currency has (a yen
 * gift has none); and a thousands separator is refused rather than guessed,
 * for the reason `parsePrintedPrice` gives. Nought is `null`: a gift of
 * nothing is not a gift. The bounds are the server's (`fundraising.amount_limits`).
 */
export function parseGiftAmount(text: string, currency: string): number | null {
  const exponent = currencyExponent(currency);
  const match = /^(\d{1,9})(?:[.,](\d+))?$/u.exec(text.trim());
  if (match === null) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > exponent) return null;
  const minor = Number(match[1]) * 10 ** exponent + Number(fraction.padEnd(exponent, '0') || '0');
  return minor > 0 ? minor : null;
}

/**
 * Minor units as the box {@link parseGiftAmount} reads ("25.00", "1500"):
 * what a kept pledge prefills the gift with. No grouping and no symbol — the
 * label names the currency — so the two round-trip exactly.
 */
export function giftAmountText(minor: number, currency: string): string {
  const exponent = currencyExponent(currency);
  if (exponent === 0) return String(minor);
  const scale = 10 ** exponent;
  return `${Math.floor(minor / scale)}.${String(minor % scale).padStart(exponent, '0')}`;
}

/*
 * ---------------------------------------------------------------------------
 * What the organizer's page offers (TASK-103d)
 * ---------------------------------------------------------------------------
 */

/**
 * The organizer's controls over a campaign, read from the manage summary the
 * way `FundraisingCampaignService` decides them:
 *
 * - `edit` — goal, currency and deadline change only while it is `active`;
 * - `close` — the {@link FUNDRAISING_CAMPAIGN_TRANSITIONS} move to `closed`;
 * - `currencyLocked` — **any** donation row, whatever its status, fixes the
 *   currency (q1041): the service asks for one row of any kind, and so does
 *   this, over the summary's newest-first list.
 */
export function fundraisingOrganizerActions(
  summary: Pick<FundraisingSummary, 'campaign' | 'donations'>,
): { readonly edit: boolean; readonly close: boolean; readonly currencyLocked: boolean } {
  const { status } = summary.campaign;
  return {
    edit: status === 'active',
    close: canTransitionFundraisingCampaign(status, 'closed'),
    currencyLocked: summary.donations.length > 0,
  };
}

/**
 * Whether the organizer may refund one gift: it was collected and can move to
 * `refunded` ({@link DONATION_TRANSITIONS}), and the campaign's one payout has
 * not been claimed — after the claim the money is the organizer's (q1038). A
 * refund already being asked of Stripe is refused by the service; the page
 * cannot see that hold and need not.
 */
export function donationRefundable(
  donation: Pick<FundraisingDonationRow, 'status'>,
  payout: Pick<FundraisingSummary['payout'], 'status'>,
): boolean {
  return (
    canTransitionDonation(donation.status, 'refunded') &&
    payout.status !== 'pending' &&
    payout.status !== 'paid'
  );
}

/**
 * How full the totals bar is drawn: `percent` capped at 100. The figure beside
 * it still says 140% when the goal is passed — a bar cannot.
 */
export function fundraisingBarPercent(totals: Pick<FundraisingTotals, 'percent'>): number {
  return Math.min(100, Math.max(0, totals.percent));
}

/**
 * The refusal codes fundraising answers with, folded into `RSVP_ERROR_CODES`.
 * The ticket codes it shares (`payments_unavailable`, `payouts_unavailable`,
 * `currency_mismatch`, `price_out_of_range`) are not repeated.
 */
export const FUNDRAISING_ERROR_CODES = [
  'fundraising_unavailable',
  'fundraising_not_fundraising_event',
  'fundraising_campaign_not_found',
  'fundraising_campaign_closed',
  'fundraising_currency_locked',
  'fundraising_deadline_invalid',
  'fundraising_donation_not_found',
  'fundraising_donation_not_refundable',
  'fundraising_pledge_not_found',
  'fundraising_pledge_exists',
] as const;
export type FundraisingErrorCode = (typeof FUNDRAISING_ERROR_CODES)[number];
