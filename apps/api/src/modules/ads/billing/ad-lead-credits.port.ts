/**
 * `AD_LEAD_CREDITS` — what `modules/services` needs of advertising to repay an
 * invalid sponsored lead (TASK-323 · `SVC-2`, PRD §12 q1516).
 *
 * `services` may not read `ad_campaigns` or write `ad_credits`, and a lead
 * credit is both: which business bought the campaign a lead was charged to and
 * in what currency, and a grant on that business's ledger. The grant is written
 * with **the caller's transaction** (the `AuditService.record` shape), so a
 * request is marked approved and its credit granted together or not at all.
 */

import type { EntityManager } from 'typeorm';

export const AD_LEAD_CREDITS = Symbol.for('jeiger:ads:lead-credits');

export interface AdLeadCreditsPort {
  /** Who bought a campaign and what it is billed in; `null` when it is not a business's. */
  campaignOf(
    campaignId: string,
  ): Promise<{ readonly businessId: string; readonly currency: string } | null>;
  /** Grant `amountMinor` to the business as a credit with source `lead`. Answers the entry's id. */
  grant(
    input: {
      readonly businessId: string;
      readonly currency: string;
      readonly amountMinor: number;
      readonly reason: string;
      readonly actorId: string;
    },
    manager: EntityManager,
  ): Promise<{ readonly creditId: string }>;
}
