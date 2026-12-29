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
 * an admin **cancel**, and no route does — so no Cancel is drawn, and the test
 * says why.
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

import { canTransitionCampaign, type AdCampaignStatus, type ConfigKey } from '@jeiger/contracts';

export const AD_CONSOLES = {
  campaigns: {
    keys: ['ads.review_mode', 'ads.budget_limits', 'ads.attribution_window_hours'],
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

export const AD_DECISIONS = ['approve', 'reject', 'suspend', 'reinstate'] as const;
export type AdDecision = (typeof AD_DECISIONS)[number];

/** The status each decision moves a campaign to. */
const TARGET: Readonly<Record<AdDecision, AdCampaignStatus>> = {
  approve: 'active',
  reject: 'rejected',
  suspend: 'suspended',
  reinstate: 'active',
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
};

/** The decisions an operator may take on a campaign in this status. */
export function adminCampaignDecisions(status: AdCampaignStatus): readonly AdDecision[] {
  return AD_DECISIONS.filter(
    (decision) =>
      (FROM[decision] === null || FROM[decision].includes(status)) &&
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
};

/** Where a decision lands the operator — a closed list the page reads back (P52). */
export function adDecisionOf(value: unknown): AdDecision | 'quality' | undefined {
  if (value === 'quality') return 'quality';
  return AD_DECISIONS.find((decision) => decision === value);
}
