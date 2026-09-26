/**
 * `AD_UPGRADE_PROMPTS` — feature map §39 "Pay-to-remove-ads conversion"
 * (TASK-092g · `MON-2`).
 *
 * A serve that showed a signed-in viewer sponsored units may ask them to go
 * ad-free; the prompt id it mints names a Redis record of that serve. The
 * checkout that follows lives in `modules/commerce`, which may not read this
 * module's keys or tables — so it asks this port, and the finance report asks
 * it for the impressions it divides by.
 */

import type { AdPlacement } from '@jeiger/contracts';

export const AD_UPGRADE_PROMPTS = Symbol.for('jeiger:ads:upgrade-prompts');

/** The serve a prompt was drawn on. */
export interface ClaimedAdPrompt {
  readonly promptId: string;
  readonly placement: AdPlacement;
  readonly servedAt: Date;
}

export interface AdUpgradePromptsPort {
  /**
   * The serve `promptId` records, when it was minted for `userId` and has not
   * expired. `null` for anything else — a forged id, somebody else's, an
   * expired one or an unreachable Redis. **Never throws**: attribution is
   * bookkeeping, and a checkout must not fail over it.
   */
  claim(promptId: string, userId: string): Promise<ClaimedAdPrompt | null>;

  /**
   * Impressions served per placement on the campaign-local days `from`..`to`
   * inclusive (`ad_daily_stats`, P89 q709). Throws on a failed read — a report
   * built on a hollow denominator would show a conversion rate nobody earned.
   */
  impressionsByPlacement(fromDay: string, toDay: string): Promise<ReadonlyMap<AdPlacement, number>>;
}
