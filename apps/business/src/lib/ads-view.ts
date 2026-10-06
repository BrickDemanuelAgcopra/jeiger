/**
 * What the Ads console draws, decided from the contracts tables the service
 * asks (P93a · `ADS-1`, `ADS-2`).
 *
 * Pure and free of `server-only`, so a unit test can hold every rule here to
 * the catalogue it restates.
 *
 * ## A control is drawn only where the service would accept it
 *
 * `campaignActionsFor` is `AD_CAMPAIGN_TRANSITIONS` read for the `advertiser`
 * actor, plus the one extra condition `CampaignService` adds on top of the
 * table — a **promotion** is bought for a number of days and is never paused,
 * resumed or submitted (it enters review when its payment settles). A
 * hand-written list of statuses would agree today and drift on the next
 * transition somebody adds (P81b).
 *
 * ## Three ways to edit a campaign
 *
 * `CampaignService.update` edits a draft or a rejected campaign freely, lets a
 * live one (`in_review`, `active`, `paused`) tune only its settings — the
 * reviewed subject and creative stay what the reviewer saw, `creative_locked`
 * otherwise — and refuses everything else. `campaignEditMode` is that sentence;
 * the form renders the locked half read-only rather than drawing inputs the
 * write would refuse.
 */

import {
  AD_CAMPAIGN_STATUSES,
  AD_PLACEMENTS,
  AD_REJECT_REASONS,
  DENY_REASONS,
  campaignCancellableByBuyer,
  campaignDayOf,
  canTransitionCampaign,
  fundingOf,
  placementAccepts,
  type AdCampaign,
  type AdCampaignStatus,
  type AdPlacement,
  type AdSubjectType,
} from '@jeiger/contracts';

export type CampaignAction = 'submit' | 'pause' | 'resume' | 'cancel';

export const CAMPAIGN_ACTIONS: readonly CampaignAction[] = ['submit', 'pause', 'resume', 'cancel'];

/** The status each action moves a campaign to — the transition table's column. */
export const CAMPAIGN_ACTION_TARGET: Readonly<Record<CampaignAction, AdCampaignStatus>> = {
  submit: 'in_review',
  pause: 'paused',
  resume: 'active',
  cancel: 'cancelled',
};

type CampaignFacts = Pick<AdCampaign, 'kind' | 'status'>;

/** The actions a buyer may take on a campaign now, in display order. */
export function campaignActionsFor(campaign: CampaignFacts): readonly CampaignAction[] {
  return CAMPAIGN_ACTIONS.filter((action) => {
    if (action === 'cancel') return campaignCancellableByBuyer(campaign.status);
    // Submitting, pausing and resuming are an auction's and an organization's `enterprise`
    // campaign's (P101c, the same advertiser transitions); a promotion's never.
    if (campaign.kind !== 'auction' && campaign.kind !== 'enterprise') return false;
    // `EnterpriseCampaignService.submit` takes a draft only — a rejected one is edited first.
    if (action === 'submit' && campaign.kind === 'enterprise' && campaign.status !== 'draft') {
      return false;
    }
    return canTransitionCampaign(campaign.status, CAMPAIGN_ACTION_TARGET[action], 'advertiser');
  });
}

export type CampaignEditMode = 'full' | 'settings' | 'none';

/** The statuses `CampaignService.update` lets tune their settings. */
export const SETTINGS_EDITABLE: readonly AdCampaignStatus[] = ['in_review', 'active', 'paused'];

/**
 * An organization's campaign is edited whole while `draft` or `rejected`, and
 * not at all after (`EnterpriseCampaignService.update`'s rule): its price and
 * cap are the contract line's, so there are no settings to tune live.
 */
export function enterpriseCampaignEditable(campaign: CampaignFacts): boolean {
  return (
    campaign.kind === 'enterprise' &&
    (campaign.status === 'draft' || campaign.status === 'rejected')
  );
}

export function campaignEditMode(campaign: CampaignFacts): CampaignEditMode {
  if (campaign.kind !== 'auction') return 'none';
  if (campaign.status === 'draft' || campaign.status === 'rejected') return 'full';
  return SETTINGS_EDITABLE.includes(campaign.status) ? 'settings' : 'none';
}

/**
 * Auctions and prepaid promotions, split the way the console lists them. An
 * organization's `enterprise` campaign (P101c) is postpaid too, but it is the
 * organization's and is drawn on its central dashboard (`/o/:id/ads`, P101i), never here.
 */
export function splitCampaigns(items: readonly AdCampaign[]): {
  readonly auctions: readonly AdCampaign[];
  readonly promotions: readonly AdCampaign[];
} {
  return {
    auctions: items.filter((item) => item.kind === 'auction'),
    promotions: items.filter((item) => fundingOf(item.kind) === 'prepaid'),
  };
}

/** The placements that can draw a subject of this type, in catalogue order. */
export function placementsFor(subject: AdSubjectType): readonly AdPlacement[] {
  return AD_PLACEMENTS.filter((placement) => placementAccepts(placement, subject));
}

/**
 * Every code this console has a sentence for.
 *
 * The ads module's own reasons, the ad-billing port's three (`payments_frozen`,
 * `unknown_method`; `not_configured` is a 503 and never reaches a client),
 * `can()`'s steps, and two **envelope codes**: a 503 carries nothing else —
 * `AllExceptionsFilter` strips a 5xx of its message and details (PRD §12 q680)
 * — so `unconfigured` and a missing Stripe key both arrive as
 * `service_unavailable` and are worded by the status.
 */
export const AD_SURFACE_REFUSALS: readonly string[] = [
  ...AD_REJECT_REASONS,
  'payments_frozen',
  'unknown_method',
  ...DENY_REASONS,
  'service_unavailable',
];

/** The `messages/` key a refusal is worded by, or `undefined` to keep the API's own sentence. */
export function adRefusalKey(code: string | undefined): string | undefined {
  if (code === undefined || !AD_SURFACE_REFUSALS.includes(code)) return undefined;
  return `ads.refusals.${code}`;
}

/** Whether a status is one the console has a label for — every one, by construction. */
export function isCampaignStatus(value: string): value is AdCampaignStatus {
  return (AD_CAMPAIGN_STATUSES as readonly string[]).includes(value);
}

/** How many days a report covers when the page is opened without a range. */
export const DEFAULT_REPORT_DAYS = 14;

/**
 * The report's default range: the last {@link DEFAULT_REPORT_DAYS} **campaign
 * days**, today included.
 *
 * A campaign counts its days in its own timezone (`campaignDayOf`, which is
 * what the stats rows are keyed by), so "today" is today where the business is
 * — a UTC date would drop the evening's figures for anybody west of Greenwich.
 * `now` is a parameter so the page passes the server's instant and a test can
 * pass any other.
 */
export function defaultReportRange(
  now: Date,
  timeZone: string,
): { readonly from: string; readonly to: string } {
  const to = campaignDayOf(now, timeZone).day;
  return { from: addDays(to, -(DEFAULT_REPORT_DAYS - 1)), to };
}

/** A calendar date moved by whole days, with no timezone involved. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** A report range from the query string, or `undefined` when it is not two ordered dates. */
export function reportRangeOf(
  from: unknown,
  to: unknown,
): { readonly from: string; readonly to: string } | undefined {
  const date = /^\d{4}-\d{2}-\d{2}$/u;
  if (typeof from !== 'string' || typeof to !== 'string') return undefined;
  if (!date.test(from) || !date.test(to) || from > to) return undefined;
  return { from, to };
}

/** The closed list a redirect's `?done=` may carry, so a URL cannot put words on the page. */
export const ADS_OUTCOMES = [
  'saved',
  'submitted',
  'paused',
  'resumed',
  'cancelled',
  'billing',
  'bought',
  'paid',
  /** P101i · an organization's billing member accepted an offered contract. */
  'accepted',
  /** P101k · a conversion key revoked, a tracking number bought or released. */
  'key_revoked',
  'number_added',
  'number_released',
  /** P101l · an audience saved or deleted; a variant saved, submitted, recalled or retired. */
  'audience_saved',
  'audience_deleted',
  'variant_saved',
  'variant_submitted',
  'variant_recalled',
  'variant_retired',
  /** P101l · a co-brand partner's answer, on its own console. */
  'co_brand_approved',
  'co_brand_declined',
  'co_brand_withdrawn',
  /** P106q · a campaign opted in to or withdrawn from partner networks; an email booking requested or cancelled. */
  'reach_on',
  'reach_off',
  'email_requested',
  'email_cancelled',
] as const;
export type AdsOutcome = (typeof ADS_OUTCOMES)[number];

export function adsOutcomeOf(value: unknown): AdsOutcome | undefined {
  return typeof value === 'string' && (ADS_OUTCOMES as readonly string[]).includes(value)
    ? (value as AdsOutcome)
    : undefined;
}

/** The outcome each action announces on the page it lands on. */
export const CAMPAIGN_ACTION_OUTCOME: Readonly<Record<CampaignAction, AdsOutcome>> = {
  submit: 'submitted',
  pause: 'paused',
  resume: 'resumed',
  cancel: 'cancelled',
};
