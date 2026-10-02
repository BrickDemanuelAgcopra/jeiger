/**
 * §40 Advertising ▸ Enterprise Ads, ▸ Audiences, ▸ Attribution (P101j ·
 * `ADS-3`; feature map §26 row 4 Super Admin "network integrations, audience
 * rules, creative engine, offline attribution, tracking numbers", §39
 * "Enterprise contract manager, custom pricing, invoicing terms"; ADR-143–145).
 *
 * Every read asks `permission.ad.read` (the Read-only Auditor's); offering,
 * changing and ending a contract and deciding a creative ask
 * `permission.ad.manage`. What the console decides is what a document gives
 * the platform: the contract an organization is offered, and creative review.
 * Accepting a contract is the organization's billing member's (a card is
 * charged); an audience is the organization's and is read here, never edited,
 * and nothing anywhere says who matches one.
 *
 * Pure and free of `server-only`: the pages, the actions and a unit test share it.
 */

import {
  AD_CONTRACT_STATUSES,
  AD_CREATIVE_VARIANT_STATUSES,
  ENTERPRISE_AD_PRODUCT_RULES,
  SELLABLE_ENTERPRISE_PRODUCTS,
  campaignDayOf,
  canTransitionContract,
  canTransitionVariant,
  currencyExponent,
  type AdAudienceRule,
  type AdContractStatus,
  type AdCreativeDecision,
  type AdCreativeVariantStatus,
  type EnterpriseAdProduct,
  type EnterprisePricing,
  type FeatureKey,
  type FlagKey,
} from '@jeiger/contracts';

export const ADVERTISING_PATH = '/advertising';
export const ENTERPRISE_ADS_PATH = '/advertising/enterprise-ads';
export const NEW_CONTRACT_PATH = '/advertising/enterprise-ads/new';
export const AUDIENCES_PATH = '/advertising/audiences';
export const ATTRIBUTION_PATH = '/advertising/attribution';

export function contractPath(contractId: string): string {
  return `${ENTERPRISE_ADS_PATH}/${encodeURIComponent(contractId)}`;
}

export function creativePath(variantId: string): string {
  return `${AUDIENCES_PATH}/creatives/${encodeURIComponent(variantId)}`;
}

export function attributionPath(campaignId: string): string {
  return `${ATTRIBUTION_PATH}/${encodeURIComponent(campaignId)}`;
}

export const AD_READ = 'permission.ad.read';
export const AD_MANAGE = 'permission.ad.manage';

/* -------------------------------------------------------------- contracts */

/** The contract list's queues, `''` for every status. */
export const CONTRACT_QUEUES = ['', ...AD_CONTRACT_STATUSES] as const;
export type ContractQueue = (typeof CONTRACT_QUEUES)[number];

export function contractQueueOf(value: unknown): ContractQueue {
  return (CONTRACT_QUEUES as readonly unknown[]).includes(value) ? (value as ContractQueue) : '';
}

export const CONTRACT_STATUS_MEANING: Readonly<Record<AdContractStatus, string>> = {
  offered:
    'Offered to the organization and waiting for its billing member to accept it with a saved card. It can still be changed or withdrawn.',
  active:
    'Accepted. Its lines price and cap the organization’s campaigns, and its invoices are charged to the billing member’s card when they fall due.',
  ended:
    'Withdrawn or ended. Its campaigns completed (or, never having run, were cancelled); what it already owed is still invoiced.',
};

/** Only an offer is changed in place (`AdContractService.update`); an accepted one is ended and offered again. */
export function contractEditable(status: AdContractStatus): boolean {
  return status === 'offered';
}

/** Withdrawn while offered, ended while active — the contracts' transition table for an administrator. */
export function contractEndable(status: AdContractStatus): boolean {
  return canTransitionContract(status, 'ended', 'admin');
}

/** The products an administrator may put on a line: everything that can serve. */
export const OFFERABLE_PRODUCTS: readonly EnterpriseAdProduct[] = SELLABLE_ENTERPRISE_PRODUCTS;

export function pricingsOf(product: EnterpriseAdProduct): readonly EnterprisePricing[] {
  return ENTERPRISE_AD_PRODUCT_RULES[product].pricing;
}

/** A metered line has a daily cap; a flat monthly one never does (`contractLineProblems`). */
export function pricingMetered(pricing: EnterprisePricing): boolean {
  return pricing !== 'flat_monthly';
}

export const PRODUCT_LABELS: Readonly<Record<EnterpriseAdProduct, string>> = {
  enhanced_profile: 'Enhanced Profile',
  showcase: 'Showcase',
  spotlight: 'Spotlight',
  display: 'Display',
  video: 'Video',
  ctv: 'Connected TV',
  audio: 'Audio',
};

export const PRICING_LABELS: Readonly<Record<EnterprisePricing, string>> = {
  cpm: 'Per thousand impressions',
  cpc: 'Per click',
  flat_monthly: 'Flat monthly fee',
};

/**
 * A typed amount in `currency`'s minor units — or `null` when it is not one
 * plain amount ("1,250" is refused rather than guessed, the menu parser's
 * rule). Up to twelve whole digits: a year's flat fees for a national brand.
 */
export function minorUnitsOf(text: string, currency: string): number | null {
  const exponent = currencyExponent(currency);
  const match = /^(\d{1,12})(?:\.(\d+))?$/u.exec(text.trim());
  if (match === null) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > exponent) return null;
  return Number(match[1]) * 10 ** exponent + Number(fraction.padEnd(exponent, '0') || '0');
}

/** The minor units written back as the box shows them. */
export function amountText(minor: number, currency: string): string {
  const exponent = currencyExponent(currency);
  if (exponent === 0) return String(minor);
  const whole = Math.trunc(minor / 10 ** exponent);
  const fraction = String(minor % 10 ** exponent).padStart(exponent, '0');
  return `${String(whole)}.${fraction}`;
}

/** `2026-10` → its first day; the term check is whole months (q975). */
export function monthStart(month: string): string | null {
  return /^\d{4}-(0[1-9]|1[0-2])$/u.test(month) ? `${month}-01` : null;
}

/** `2026-10` → its last day. */
export function monthEnd(month: string): string | null {
  if (monthStart(month) === null) return null;
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

/** A stored date back to the month box. */
export function monthOf(date: string | null): string {
  return date === null ? '' : date.slice(0, 7);
}

/* -------------------------------------------------------------- creatives */

export type CreativeDecisionKind = AdCreativeDecision['decision'];

export const CREATIVE_DECISION_TARGET: Readonly<
  Record<CreativeDecisionKind, AdCreativeVariantStatus>
> = {
  approve: 'approved',
  reject: 'rejected',
  retire: 'retired',
};

/** The decisions an administrator may take on a variant now, from the transition table. */
export function creativeDecisionsFrom(status: AdCreativeVariantStatus): CreativeDecisionKind[] {
  return (Object.keys(CREATIVE_DECISION_TARGET) as CreativeDecisionKind[]).filter((decision) =>
    canTransitionVariant(status, CREATIVE_DECISION_TARGET[decision], 'admin'),
  );
}

export const CREATIVE_QUEUES = [
  'in_review',
  ...AD_CREATIVE_VARIANT_STATUSES.filter((s) => s !== 'in_review'),
] as const;

export function creativeStatusOf(value: unknown): AdCreativeVariantStatus | undefined {
  return (AD_CREATIVE_VARIANT_STATUSES as readonly unknown[]).includes(value)
    ? (value as AdCreativeVariantStatus)
    : undefined;
}

/* -------------------------------------------------------------- audiences */

/**
 * A rule as the console shows it: its kind and its bounds — how many locations
 * it names and over how many days — never the ids it picks (P100g's rule).
 */
export function audienceRuleSummary(rule: AdAudienceRule): string {
  switch (rule.kind) {
    case 'retargeting':
      return `People who ${rule.event === 'seen' ? 'saw' : 'clicked'} the organization’s ads in the last ${String(rule.withinDays)} days`;
    case 'followers':
      return `Followers of ${locationsPhrase(rule.locationIds.length)}`;
    case 'reviewers':
      return `Reviewers of ${locationsPhrase(rule.locationIds.length)} in the last ${String(rule.withinDays)} days`;
    case 'diners':
      return `Diners at ${locationsPhrase(rule.locationIds.length)} in the last ${String(rule.withinDays)} days`;
    case 'service_customers':
      return `Service customers of ${locationsPhrase(rule.locationIds.length)} in the last ${String(rule.withinDays)} days`;
  }
}

function locationsPhrase(count: number): string {
  if (count === 0) return 'any of its locations';
  return count === 1 ? '1 named location' : `${String(count)} named locations`;
}

/* -------------------------------------------------------------- switches */

export interface ExplainedSwitch<K extends string> {
  readonly key: K;
  readonly decides: string;
}

export const ENTERPRISE_ADS_FLAGS = [
  {
    key: 'enterprise_ads',
    decides:
      'Enterprise advertising: contracts accepted, campaigns built and served. Off, nothing new starts and nothing serves; running campaigns can still be paused or cancelled.',
  },
  {
    key: 'ads_offline_attribution',
    decides:
      'The Conversion API, Store Visits and call-tracking numbers. Off, no key or number is created and nothing offline is credited; numbers already bought still forward calls.',
  },
  {
    key: 'ads_audiences',
    decides:
      'Audiences and retargeting. Off, no audience is saved, nobody is remembered for retargeting, and a campaign naming an audience serves nothing (q997).',
  },
  {
    key: 'ads_creative_engine',
    decides:
      'Co-branded and dynamic-content variants. Off, none is created or approved by a partner, and only each campaign’s own creative serves.',
  },
] as const satisfies readonly ExplainedSwitch<FlagKey>[];

export const ENTERPRISE_ADS_FEATURES = [
  {
    key: 'enterprise.ads',
    decides:
      'Accepting a contract and building, submitting and resuming its campaigns — asked of the organization member who acts.',
  },
] as const satisfies readonly ExplainedSwitch<FeatureKey>[];

/** The closed list a redirect's `?done=` may carry. */
export const ENTERPRISE_ADS_OUTCOMES = ['offered', 'saved', 'ended', 'decided'] as const;
export type EnterpriseAdsOutcome = (typeof ENTERPRISE_ADS_OUTCOMES)[number];

export function enterpriseAdsOutcomeOf(value: unknown): EnterpriseAdsOutcome | undefined {
  return (ENTERPRISE_ADS_OUTCOMES as readonly unknown[]).includes(value)
    ? (value as EnterpriseAdsOutcome)
    : undefined;
}

export const ENTERPRISE_ADS_OUTCOME_TEXT: Readonly<Record<EnterpriseAdsOutcome, string>> = {
  offered: 'Contract offered. The organization’s billing member accepts it from their console.',
  saved: 'Offer saved.',
  ended: 'Contract ended.',
  decided: 'Decision recorded.',
};

/* ------------------------------------------------------------ attribution */

export const ATTRIBUTION_DEFAULT_DAYS = 14;

/**
 * A report's range of **campaign days** — days in the campaign's own zone,
 * which is what its figures are keyed by: the two dates in the query when they
 * are two ordered dates, else the last fourteen days ending today there.
 */
export function attributionRangeOf(
  from: unknown,
  to: unknown,
  now: Date,
  timeZone: string,
): { readonly from: string; readonly to: string } {
  const date = /^\d{4}-\d{2}-\d{2}$/u;
  if (typeof from === 'string' && typeof to === 'string' && date.test(from) && date.test(to)) {
    if (from <= to) return { from, to };
  }
  const today = campaignDayOf(now, timeZone).day;
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  const start = new Date(Date.UTC(year, month - 1, day - (ATTRIBUTION_DEFAULT_DAYS - 1)));
  return { from: start.toISOString().slice(0, 10), to: today };
}
