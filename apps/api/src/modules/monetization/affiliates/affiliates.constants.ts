/**
 * Names the affiliate program writes into `admin_audit`, and its Redis keys
 * (TASK-106c).
 */

export const AFFILIATE_AUDIT_ENTITY_TYPES = {
  partner: 'partner',
  contract: 'partner_contract',
  link: 'affiliate_link',
  payout: 'affiliate_payout',
} as const;

export const AFFILIATE_AUDIT_ACTIONS = {
  partnerCreate: 'partner.create',
  partnerUpdate: 'partner.update',
  partnerTransition: 'partner.transition',
  contractCreate: 'partner_contract.create',
  contractTransition: 'partner_contract.transition',
  linkCreate: 'affiliate_link.create',
  linkDisable: 'affiliate_link.disable',
  payoutRetry: 'affiliate_payout.retry',
} as const;

/**
 * TASK-106i · the affiliates queue, drained by `api-worker` alone: one hourly
 * job (`affiliates.payout_cron`) that decides payouts and pays them.
 */
export const AFFILIATES_QUEUE = 'affiliates';
export const AFFILIATE_PAYOUT_JOB = 'affiliate-payouts';
export const AFFILIATE_PAYOUT_SCHEDULER_ID = 'affiliate-payouts-scheduler';
/** Partners decided, and payouts tried, per run; the next run takes the rest. */
export const AFFILIATE_PAYOUT_BATCH = 200;

/** Page sizes for the keyset lists. */
export const AFFILIATES_DEFAULT_PAGE = 50;
export const AFFILIATES_MAX_PAGE = 100;

/**
 * How far back a purchase looks for its buyer's clicks: the longest cookie
 * window a contract can give, so no click whose window could still hold is
 * left unread.
 */
export const AFFILIATE_LOOKBACK_DAYS = 90;

/** The `cache` Redis role's keys. */
export const affiliateKeys = {
  /** The day's salt for network keys (two days' life, the P79 rule). */
  salt: (day: string): string => `aff:salt:${day}`,
  /** The fixed-window prefix for click velocity. */
  velocity: 'aff:vel',
} as const;

export const AFFILIATE_SALT_TTL_SECONDS = 2 * 86_400;
