/**
 * Advertising and Monetization ▸ Ad Auction & CPC — the rows each console
 * edits, and the decisions a campaign offers an operator (`ADS-1`, `ADS-2`,
 * `MON-2`; feature map §26, §39, §40; P95 · TASK-095).
 *
 * ## The decisions come from the transition table
 *
 * `AD_CAMPAIGN_TRANSITIONS` is what `CampaignService` applies under the
 * campaign's lock, so {@link adminCampaignDecisions} asks it rather than
 * listing statuses by hand (P81b): approve and reject exist only where
 * `in_review` → `active`/`rejected` is an admin move, suspend where `→
 * suspended` is, reinstate where `suspended → active` is. The table also lets
 * an admin **cancel**; since TASK-320 a route takes it for an **auction**
 * campaign, so Cancel is drawn for that kind alone — a paid promotion is ended
 * by rejecting it in review, which refunds it.
 *
 * ## One home per `ads.*` row
 *
 * `GET /admin/ads/rules` resolves ten keys. Each is edited on exactly one
 * screen here; `ads.organizer_boosts_max` stays explained on Boosts/Spotlights
 * (P87e) and edited in Global Settings, as before. P101j added the two
 * enterprise rows, each on the page that explains it.
 *
 * Pure: no `server-only`, so the test imports it directly.
 */

import {
  canTransitionCampaign,
  type AdCampaignKind,
  type AdCampaignStatus,
  type AdCreditKind,
  type AdCreditSource,
  type AdReviewReason,
  type ConfigKey,
} from '@jeiger/contracts';

export const AD_CONSOLES = {
  campaigns: {
    keys: [
      'ads.review_mode',
      // TASK-319 · the categories whose listings may not advertise.
      'ads.restricted_category_ids',
      'ads.budget_limits',
      'ads.attribution_window_hours',
    ],
  },
  placements: {
    keys: ['ads.inventory', 'ads.cache_seconds', 'ads.upgrade_prompt_hours'],
  },
  auction: {
    keys: [
      'ads.weights',
      // TASK-315 · first or second price (PRD §12 q1515).
      'ads.auction_pricing',
      'ads.invalid_click_rules',
      'ads.flush_cron',
      'ads.billing_cron',
      // TASK-318 · the days a declined card is charged again; empty is never (q516).
      'ads.card_retry_days',
    ],
  },
  /** P101j · ▸ Audiences: how many audiences, how long retargeting remembers, how many variants. */
  audiences: { keys: ['ads.audiences'] },
  /** P101j · ▸ Attribution: the reporting window's grace, keys an organization holds, ring time. */
  attribution: { keys: ['ads.offline_attribution'] },
  /** P106n · ▸ Placements ▸ Email: the frequency cap, per region, with no default (q1124). */
  email: { keys: ['ads.email.frequency_cap'] },
} as const satisfies Record<string, { readonly keys: readonly ConfigKey[] }>;

export const AD_DECISIONS = ['approve', 'reject', 'suspend', 'reinstate', 'cancel'] as const;
export type AdDecision = (typeof AD_DECISIONS)[number];

/** The status each decision moves a campaign to. */
const TARGET: Readonly<Record<AdDecision, AdCampaignStatus>> = {
  approve: 'active',
  reject: 'rejected',
  suspend: 'suspended',
  reinstate: 'active',
  cancel: 'cancelled',
};

/**
 * The route-level guard each decision adds on top of the table: a review is
 * only of an `in_review` campaign, a reinstatement only of a `suspended` one
 * (`in_review → active` is in the table too, and is approval, not reinstating).
 */
const FROM: Readonly<Record<AdDecision, readonly AdCampaignStatus[] | null>> = {
  approve: ['in_review'],
  reject: ['in_review'],
  suspend: null,
  reinstate: ['suspended'],
  cancel: null,
};

/** The decisions an operator may take on a campaign in this status. */
export function adminCampaignDecisions(
  status: AdCampaignStatus,
  /** What is being decided; `POST …/cancel` refuses anything but an auction campaign. */
  kind: AdCampaignKind = 'auction',
): readonly AdDecision[] {
  return AD_DECISIONS.filter(
    (decision) =>
      (FROM[decision] === null || FROM[decision].includes(status)) &&
      (decision !== 'cancel' || kind === 'auction') &&
      canTransitionCampaign(status, TARGET[decision], 'admin'),
  );
}

/** Whether a campaign's quality may be set. Anything not over is still served or servable. */
export function qualityEditable(status: AdCampaignStatus): boolean {
  return status !== 'completed' && status !== 'cancelled';
}

export const AD_DECISION_LABELS: Readonly<Record<AdDecision, string>> = {
  approve: 'Approve',
  reject: 'Reject',
  suspend: 'Suspend',
  reinstate: 'Reinstate',
  cancel: 'Cancel for good',
};

/** Where a decision lands the operator — a closed list the page reads back (P52). */
export function adDecisionOf(value: unknown): AdDecision | 'quality' | undefined {
  if (value === 'quality') return 'quality';
  return AD_DECISIONS.find((decision) => decision === value);
}

/*
 * ---------------------------------------------------------------------------
 * Ad credits (TASK-320 · `ADS-4`) — one advertiser's page, under Advertisers.
 * ---------------------------------------------------------------------------
 */

/** `/advertising/advertisers/<businessId>` — the advertiser's credits. */
export function advertiserPath(businessId: string): string {
  return `/advertising/advertisers/${businessId}`;
}

/** What a credit entry is, in words. */
export const AD_CREDIT_KIND_LABELS: Readonly<Record<AdCreditKind, string>> = {
  grant: 'Granted',
  apply: 'Spent on an invoice',
  void: 'Taken back',
};

/** What a credit is for, in words. */
export const AD_CREDIT_SOURCE_LABELS: Readonly<Record<AdCreditSource, string>> = {
  goodwill: 'Goodwill',
  invalid_clicks: 'Clicks that should not have been charged',
  lead: 'An invalid sponsored lead',
};

/** The landing sentence after a write, read back through a closed list. */
export const AD_CREDIT_OUTCOMES = {
  granted: 'The credit was granted. It comes off the auction spend on the next invoice.',
  voided: 'What was left of that credit was taken back.',
} as const;

export function adCreditOutcomeOf(raw: string | undefined): string | undefined {
  return raw !== undefined && Object.hasOwn(AD_CREDIT_OUTCOMES, raw)
    ? AD_CREDIT_OUTCOMES[raw as keyof typeof AD_CREDIT_OUTCOMES]
    : undefined;
}

/**
 * Which grants a "take back" form is drawn for: a grant nobody voided yet,
 * while its currency still holds a balance. The API decides the amount — what
 * invoices already spent stays spent — and refuses when nothing is left.
 */
export function voidableGrantIds(credits: {
  readonly balances: readonly { readonly currency: string; readonly balanceMinor: number }[];
  readonly entries: readonly {
    readonly id: string;
    readonly kind: AdCreditKind;
    readonly currency: string;
    readonly grantId: string | null;
  }[];
}): ReadonlySet<string> {
  const voided = new Set(
    credits.entries.flatMap((entry) =>
      entry.kind === 'void' && entry.grantId !== null ? [entry.grantId] : [],
    ),
  );
  const holding = new Set(
    credits.balances.filter((balance) => balance.balanceMinor > 0).map((b) => b.currency),
  );
  return new Set(
    credits.entries
      .filter(
        (entry) => entry.kind === 'grant' && !voided.has(entry.id) && holding.has(entry.currency),
      )
      .map((entry) => entry.id),
  );
}

/**
 * TASK-320 · the window a campaign's report is read for on its console page:
 * the `days` UTC days ending today, as `YYYY-MM-DD` — the shape the report
 * route takes.
 */
export function campaignReportRange(
  now: Date,
  days = 30,
): { readonly from: string; readonly to: string } {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(to.getTime() - (days - 1) * 86_400_000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/** TASK-319 · the rule a rejection names, as the reviewer picks it. */
export const AD_REVIEW_REASON_LABELS: Readonly<Record<AdReviewReason, string>> = {
  misleading_claim: 'A claim a customer could not rely on',
  prohibited_product: 'Something that may not be advertised',
  restricted_category: 'A kind of business that may not advertise',
  image_not_acceptable: 'A picture that cannot be shown',
  trademark: 'Somebody else’s name or mark',
  other: 'Other — the note says it',
};
