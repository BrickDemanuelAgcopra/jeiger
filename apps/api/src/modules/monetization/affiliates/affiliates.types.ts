/**
 * The affiliate program's refusals (TASK-106c · `MON-4`).
 */

import type { AffiliateRejection } from '@jeiger/contracts';

// Moved to contracts at TASK-106p so the dashboard words every refusal.
export { AFFILIATE_REJECTIONS, type AffiliateRejection } from '@jeiger/contracts';

/** A write the program's rules refuse. The controller maps the reason to a status. */
export class AffiliateRejectedError extends Error {
  constructor(
    readonly reason: AffiliateRejection,
    message: string,
  ) {
    super(message);
    this.name = 'AffiliateRejectedError';
  }
}
