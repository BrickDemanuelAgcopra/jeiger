/**
 * Implementation shape only — queue and job names, Redis key builders and the
 * TTLs of counters. No product rule is here: every number an administrator
 * might change is an `ads.*` config key.
 */

import type { AdPlacement } from '@jeiger/contracts';

export const ADS_QUEUE = 'ads';
/** Copy the Redis counters into `ad_daily_stats` and close campaigns whose window ended. */
export const ADS_FLUSH_JOB = 'ads-flush';
export const ADS_FLUSH_SCHEDULER_ID = 'ads-flush:v1';
/** Invoice and charge each advertiser's completed days of auction spend. */
export const ADS_BILLING_JOB = 'ads-billing';
export const ADS_BILLING_SCHEDULER_ID = 'ads-billing:v1';

/** How many dirty counter sets one flush copies before re-enqueuing itself. */
export const FLUSH_BATCH = 500;

/** Day counters outlive their day long enough for a late flush and a billing run. */
export const DAY_COUNTER_TTL_SECONDS = 4 * 86_400;
/** Month counters outlive the longest month plus the billing lag. */
export const MONTH_COUNTER_TTL_SECONDS = 40 * 86_400;
/** A random salt per UTC day; kept two days so a click just after midnight still matches. */
export const SALT_TTL_SECONDS = 2 * 86_400;

const P = 'ads';

/**
 * Every Redis key the module writes, built in one place. `{cid}` is a campaign
 * id, `{day}` the campaign's local `YYYY-MM-DD`, `{month}` its `YYYY-MM`.
 */
export const adKeys = {
  /** Spend today, in milli-minor units — the pacing truth (PDD §13). */
  spendDay: (cid: string, day: string) => `${P}:spend:${cid}:${day}`,
  spendMonth: (cid: string, month: string) => `${P}:spend:${cid}:m:${month}`,
  impressionsDay: (cid: string, day: string) => `${P}:impday:${cid}:${day}`,
  clicksDay: (cid: string, day: string) => `${P}:clkday:${cid}:${day}`,
  /** Per placement, for the statistics row. */
  stat: (
    field: 'imp' | 'clk' | 'inv' | 'spend' | 'lead' | 'conv',
    cid: string,
    day: string,
    placement: AdPlacement,
  ) => `${P}:st:${field}:${cid}:${day}:${placement}`,
  /** The set of `cid|day|placement` whose counters moved since the last flush. */
  dirty: () => `${P}:dirty`,
  frequency: (viewerKey: string, cid: string, day: string) =>
    `${P}:freq:${viewerKey}:${cid}:${day}`,
  impression: (impressionId: string) => `${P}:i:${impressionId}`,
  /** TASK-092g · one "remove ads" prompt: the account, placement and instant it was served. */
  upgradePrompt: (promptId: string) => `${P}:up:${promptId}`,
  clicked: (impressionId: string) => `${P}:ic:${impressionId}`,
  viewerClicks: (viewerKey: string, cid: string, day: string) =>
    `${P}:vc:${viewerKey}:${cid}:${day}`,
  networkClicks: (networkKey: string, hour: number) => `${P}:nc:${networkKey}:${hour}`,
  salt: (utcDay: string) => `${P}:salt:${utcDay}`,
  /** The last valid click on a subject, for attribution. */
  attributionSubject: (userId: string, subjectType: string, subjectId: string) =>
    `${P}:attr:s:${userId}:${subjectType}:${subjectId}`,
  attributionBusiness: (userId: string, businessId: string) =>
    `${P}:attr:b:${userId}:${businessId}`,
  attributed: (kind: 'lead' | 'conversion', userId: string, cid: string, day: string) =>
    `${P}:attr:done:${kind}:${userId}:${cid}:${day}`,
  /** P101d · a clicked enterprise unit, for offline attribution: no viewer, only the unit. */
  unitClick: (impressionId: string) => `${P}:cv:${impressionId}`,
  /** TASK-101p · a counter code → the clicked unit it credits (q987). */
  counterCode: (code: string) => `${P}:cc:${code}`,
  /** TASK-101p · a clicked unit → its counter code, so asking twice answers one code. */
  unitCounterCode: (impressionId: string) => `${P}:ccu:${impressionId}`,
  /**
   * P101g · an organization's retargeting list: salted viewer keys scored by
   * the instant they last saw (or clicked) one of its units. Redis only.
   */
  retargeting: (organizationId: string, event: 'seen' | 'clicked') =>
    `${P}:rt:${organizationId}:${event}`,
  /** P101g · the organization's retargeting salt, which expires with its lists. */
  retargetingSalt: (organizationId: string) => `${P}:rt:salt:${organizationId}`,
  retargetingSaltPattern: () => `${P}:rt:salt:*`,
};

/** One dirty-set member: which counter set to copy. */
export function dirtyMember(cid: string, day: string, placement: AdPlacement): string {
  return `${cid}|${day}|${placement}`;
}

export function parseDirtyMember(
  member: string,
): { readonly campaignId: string; readonly day: string; readonly placement: AdPlacement } | null {
  const [campaignId, day, placement] = member.split('|');
  if (campaignId === undefined || day === undefined || placement === undefined) return null;
  return { campaignId, day, placement: placement as AdPlacement };
}
