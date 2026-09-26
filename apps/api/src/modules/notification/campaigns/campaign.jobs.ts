/**
 * The `marketing` queue's one job (P90d): fan out one page of a campaign.
 * Self-enqueued page after page, so a campaign to a country is many short jobs
 * with their own retries rather than one that can die halfway.
 */

export const MARKETING_QUEUE = 'marketing' as const;
export const MARKETING_FANOUT_JOB = 'campaign-fanout';

export interface MarketingFanoutJob {
  readonly campaignId: string;
  /** The last consenting account id of the previous page; `null` on page 0. */
  readonly cursor: string | null;
  readonly page: number;
}
