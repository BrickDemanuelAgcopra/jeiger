/**
 * Network reach and email placements, as the Ads section draws them (P106q ·
 * `MON-3` over P106e's `/businesses/:id/ads/{campaigns/:cid/network-reach,
 * email/*}`; feature map §39 "Syndicated / off-platform advertising" — "opt-in
 * to network reach" — and "Email & newsletter advertising" — "buy email
 * placements"; ADR-166).
 *
 * Pure and free of `server-only`, so a unit test can sweep every rule here
 * against the contracts tables the services ask.
 *
 * ## A control is drawn only where the service would accept it
 *
 * - **Opt in** asks three things in `SyndicationService.optIn`: the campaign
 *   can still run (`campaignCanSyndicate`, `campaign_not_eligible`), the
 *   switch is on (`reach.available`, `syndication_unavailable`), and
 *   `@Requires('ads.campaigns')`. Where one fails the panel says which in
 *   words — never which switch or country (the `Gate` rule).
 * - **Withdraw** is never gated: a lapsed plan or a switch turned off must
 *   still let a business stop.
 * - **Cancel** a booking is `canTransitionEmailBooking(status, 'cancelled')`,
 *   the table the service asks under its lock.
 * - The booking form offers only the campaigns that can still run, and is not
 *   drawn at all when there is no open slot or no such campaign.
 */

import {
  EMAIL_AD_BOOKING_MAX_DAYS,
  EMAIL_AD_MAX_SENDS,
  EMAIL_AD_MIN_SENDS,
  EmailAdBookingRequestSchema,
  campaignCanSyndicate,
  canTransitionEmailBooking,
  type AdCampaign,
  type AdNetworkReach,
  type EmailAdBooking,
  type EmailAdBookingRequest,
  type EmailAdBookingStatus,
  type EmailAdSlot,
  type GateOutcome,
} from '@jeiger/contracts';

import { fromZod, type ActionFailure } from '@/actions/action-result';
import { adsTabPath } from '@/lib/ads-nav';

/* ---------------------------------------------------------- network reach */

/**
 * What the reach panel offers.
 *
 * - `withdraw` — opted in: the only control, whatever the gate says;
 * - `offer` — Opt in is drawn;
 * - `not_eligible` — a promotion, or a campaign that can never run again;
 * - `unavailable` — the switch is off where the campaign runs;
 * - `gated` — `can('ads.campaigns')` refuses; the gate's own notice is drawn.
 */
export type ReachControl = 'withdraw' | 'offer' | 'not_eligible' | 'unavailable' | 'gated';

export function reachControlOf(
  reach: Pick<AdNetworkReach, 'available' | 'optedIn'>,
  campaign: Pick<AdCampaign, 'kind' | 'status'>,
  gate: GateOutcome,
): ReachControl {
  if (reach.optedIn) return 'withdraw';
  if (!campaignCanSyndicate(campaign)) return 'not_eligible';
  if (!reach.available) return 'unavailable';
  return gate === 'allow' ? 'offer' : 'gated';
}

export const REACH_MOVES = ['opt_in', 'withdraw'] as const;
export type ReachMove = (typeof REACH_MOVES)[number];

/** A delivery row with the network it ran on, newest day first. */
export interface ReachDayRow {
  readonly day: string;
  readonly networkName: string | null;
  readonly impressions: number;
  readonly clicks: number;
  readonly spendMinor: number;
}

/**
 * The reach's days, each named by its network. A network the campaign is no
 * longer listed with (a day outliving its row) keeps its figures and is drawn
 * without a name rather than dropped.
 */
export function reachDayRows(reach: Pick<AdNetworkReach, 'networks' | 'days'>): ReachDayRow[] {
  const names = new Map(reach.networks.map((network) => [network.networkId, network.name]));
  return reach.days
    .map((day) => ({
      day: day.day,
      networkName: names.get(day.networkId) ?? null,
      impressions: day.impressions,
      clicks: day.clicks,
      spendMinor: day.spendMinor,
    }))
    .toSorted((left, right) =>
      left.day === right.day
        ? (left.networkName ?? '').localeCompare(right.networkName ?? '')
        : right.day.localeCompare(left.day),
    );
}

/* ------------------------------------------------------- email placements */

export const EMAIL_SEGMENT = 'email';

export function emailPlacementsPath(businessId: string): string {
  return adsTabPath(businessId, EMAIL_SEGMENT);
}

export function emailBookingPath(businessId: string, bookingId: string): string {
  return `${emailPlacementsPath(businessId)}/${encodeURIComponent(bookingId)}`;
}

export function emailBookingCancellable(status: EmailAdBookingStatus): boolean {
  return canTransitionEmailBooking(status, 'cancelled');
}

/** The campaigns a booking may name, in the order the list gave them. */
export function bookableCampaigns(campaigns: readonly AdCampaign[]): readonly AdCampaign[] {
  return campaigns.filter((campaign) => campaignCanSyndicate(campaign));
}

/**
 * Why there is no booking form, or `undefined` when there is one. Slots first:
 * with none open there is nothing to book whatever the campaigns are.
 */
export function emailFormWaitOf(
  slots: readonly EmailAdSlot[],
  campaigns: readonly AdCampaign[],
  gate: GateOutcome,
): 'no_slots' | 'no_campaigns' | 'gated' | undefined {
  if (slots.length === 0) return 'no_slots';
  if (bookableCampaigns(campaigns).length === 0) return 'no_campaigns';
  return gate === 'allow' ? undefined : 'gated';
}

/**
 * A slot's name for a booking, or `null` — `GET …/email/slots` lists only the
 * open ones, so a booking in a slot that has since closed cannot be named
 * (PRD §12 q1143).
 */
export function slotNameOf(slots: readonly EmailAdSlot[], slotId: string): string | null {
  return slots.find((slot) => slot.id === slotId)?.name ?? null;
}

/** A campaign's name for a booking, or `null` when the list could not say. */
export function campaignNameOf(
  campaigns: readonly Pick<AdCampaign, 'id' | 'name'>[],
  campaignId: string,
): string | null {
  return campaigns.find((campaign) => campaign.id === campaignId)?.name ?? null;
}

/** How far through its sends a booking is, as a whole percentage for a meter. */
export function sendsProgress(booking: Pick<EmailAdBooking, 'sends' | 'maxSends'>): number {
  if (booking.maxSends <= 0) return 0;
  return Math.min(100, Math.floor((booking.sends * 100) / booking.maxSends));
}

export const EMAIL_BOOKING_FIELDS = {
  slotId: 'slotId',
  campaignId: 'campaignId',
  startsOn: 'startsOn',
  endsOn: 'endsOn',
  maxSends: 'maxSends',
} as const;

const CHECK_FIELDS = 'Check the highlighted fields.';

/** One sentence per box, in place of zod's (the TASK-106g rule). */
export const EMAIL_BOOKING_SENTENCES: Readonly<Record<string, string>> = {
  slotId: 'Choose the email slot to book.',
  campaignId: 'Choose one of this listing’s campaigns.',
  startsOn: 'Enter the first day, as a date.',
  endsOn: `Enter the last day: on or after the first, and at most ${String(EMAIL_AD_BOOKING_MAX_DAYS)} days in all.`,
  maxSends: `Enter a whole number of sends from ${EMAIL_AD_MIN_SENDS.toLocaleString('en')} to ${EMAIL_AD_MAX_SENDS.toLocaleString('en')}.`,
};

type Parsed<T> = { readonly ok: true; readonly data: T } | ActionFailure;

/**
 * The booking form, read into the request body. The sends box takes digits
 * with thousands separators (`25,000`, `25 000`); anything else is named on
 * the box rather than rounded.
 */
export function parseEmailBookingForm(form: FormData): Parsed<EmailAdBookingRequest> {
  const text = (name: string): string => String(form.get(name) ?? '').trim();
  const sendsText = text(EMAIL_BOOKING_FIELDS.maxSends).replaceAll(/[\s,.  ]/gu, '');
  const parsed = EmailAdBookingRequestSchema.safeParse({
    slotId: text(EMAIL_BOOKING_FIELDS.slotId),
    campaignId: text(EMAIL_BOOKING_FIELDS.campaignId),
    startsOn: text(EMAIL_BOOKING_FIELDS.startsOn),
    endsOn: text(EMAIL_BOOKING_FIELDS.endsOn),
    maxSends: /^\d{1,9}$/u.test(sendsText) ? Number(sendsText) : Number.NaN,
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const refusal = fromZod(parsed.error, CHECK_FIELDS);
  const fieldErrors = refusal.fieldErrors.map((error) =>
    Object.assign({}, error, { message: EMAIL_BOOKING_SENTENCES[error.path] ?? error.message }),
  );
  return { ...refusal, fieldErrors };
}
