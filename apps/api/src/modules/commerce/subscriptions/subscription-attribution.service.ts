/**
 * Where a subscription was sold, and the "remove ads" prompt that sold it
 * (TASK-092g · `MON-2`, `MON-5`; feature map §39 "Pay-to-remove-ads conversion
 * … conversion analytics (ad impression → upgrade)"; ADR-126).
 *
 * Three jobs, each of which must never cost anybody a sale:
 *
 * 1. **Resolve** a checkout's `adPromptId`: claimed through `AD_UPGRADE_PROMPTS`
 *    (theirs, unexpired) and kept only when the plan bought grants `ads.free`
 *    — an upgrade to a plan that still shows advertising is not an ad-free
 *    conversion, whatever brought the buyer there. Anything else is `null`.
 * 2. **Record** it, once, beside the subscription (`subscription_attributions`)
 *    together with the checkout's surface, which was dropped before this.
 * 3. **Answer** the first charge: the invoice webhook asks what the checkout
 *    knew, and the ledger row it writes carries the surface and the prompt.
 *
 * The report divides the upgrades the ledger holds by the impressions the ads
 * module counted, per placement.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AD_PLACEMENTS,
  adFreeConversionRate,
  utcDayOf,
  type AdFreeConversionReport,
  type AdFreeConversionRow,
  type AdPlacement,
  type CommerceSurface,
  type CurrencyCode,
} from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import {
  AD_UPGRADE_PROMPTS,
  type AdUpgradePromptsPort,
  type ClaimedAdPrompt,
} from '../../ads/serving/upgrade-prompts.port.js';
import {
  PLAN_IN_FORCE,
  type PlanInForcePort,
} from '../../entitlement/subscriptions/plan-in-force.port.js';

/** The ledger metadata keys an attributed upgrade carries. */
export const AD_PROMPT_METADATA = { id: 'ad_prompt_id', placement: 'ad_placement' } as const;

export interface CheckoutAttribution {
  readonly surface: CommerceSurface;
  readonly prompt: ClaimedAdPrompt | null;
}

const PLACEMENTS: ReadonlySet<string> = new Set(AD_PLACEMENTS);

@Injectable()
export class SubscriptionAttributionService {
  private readonly logger = new Logger(SubscriptionAttributionService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(PLAN_IN_FORCE) private readonly plans: PlanInForcePort,
    // A composition root without the ads module attributes nothing to a prompt.
    @Optional() @Inject(AD_UPGRADE_PROMPTS) private readonly prompts?: AdUpgradePromptsPort,
  ) {}

  /** The prompt a checkout carried, when it counts. Never throws. */
  async resolvePrompt(
    userId: string,
    planId: string,
    promptId: string | null | undefined,
  ): Promise<ClaimedAdPrompt | null> {
    if (promptId == null || this.prompts === undefined) return null;
    try {
      const prompt = await this.prompts.claim(promptId, userId);
      if (prompt === null) return null;
      return (await this.plans.grantsFeature(planId, 'ads.free')) ? prompt : null;
    } catch (error) {
      this.logger.warn(`an upgrade prompt was not attributed: ${messageOf(error)}`);
      return null;
    }
  }

  /** Written once per subscription; a failure is logged, never raised — the card is charged. */
  async record(subscriptionId: string, attribution: CheckoutAttribution): Promise<void> {
    try {
      await this.dataSource.query(
        `INSERT INTO subscription_attributions
           (subscription_id, surface, ad_prompt_id, ad_placement, ad_served_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (subscription_id) DO NOTHING`,
        [
          subscriptionId,
          attribution.surface,
          attribution.prompt?.promptId ?? null,
          attribution.prompt?.placement ?? null,
          attribution.prompt?.servedAt ?? null,
        ],
      );
    } catch (error) {
      this.logger.error(
        `subscription ${subscriptionId} was sold but its attribution was not recorded: ${messageOf(error)}`,
      );
    }
  }

  /** What the checkout knew, for the first charge's ledger row. `null` when nothing was recorded. */
  async checkoutOf(subscriptionId: string): Promise<CheckoutAttribution | null> {
    try {
      const rows = await this.dataSource.query<
        {
          surface: CommerceSurface;
          ad_prompt_id: string | null;
          ad_placement: AdPlacement | null;
          ad_served_at: Date | null;
        }[]
      >(
        `SELECT surface, ad_prompt_id, ad_placement, ad_served_at
           FROM subscription_attributions WHERE subscription_id = $1`,
        [subscriptionId],
      );
      const row = rows[0];
      if (row === undefined) return null;
      return {
        surface: row.surface,
        prompt:
          row.ad_prompt_id === null || row.ad_placement === null || row.ad_served_at === null
            ? null
            : {
                promptId: row.ad_prompt_id,
                placement: row.ad_placement,
                servedAt: row.ad_served_at,
              },
      };
    } catch (error) {
      this.logger.warn(`could not read ${subscriptionId}'s attribution: ${messageOf(error)}`);
      return null;
    }
  }

  /**
   * `GET /admin/finance/ad-free-conversions` — succeeded subscription charges
   * carrying a prompt (a web subscription's first charge, a lifetime sale) in
   * `[from, to)`, per placement, over the impressions served on the UTC days
   * the window touches.
   */
  async conversions(window: { from: Date; to: Date }): Promise<AdFreeConversionReport> {
    const rows = await this.dataSource.query<
      { placement: string; currency: string; conversions: string; amount: string }[]
    >(
      `SELECT metadata ->> '${AD_PROMPT_METADATA.placement}' AS placement,
              currency,
              count(*)::text AS conversions,
              sum(amount)::text AS amount
         FROM transactions
        WHERE type = 'subscription'
          AND status = 'succeeded'
          AND metadata ? '${AD_PROMPT_METADATA.id}'
          AND created_at >= $1 AND created_at < $2
        GROUP BY 1, 2`,
      [window.from, window.to],
    );
    const lastDay = new Date(Math.max(window.from.getTime(), window.to.getTime() - 1));
    const impressions =
      this.prompts === undefined
        ? new Map<AdPlacement, number>()
        : await this.prompts.impressionsByPlacement(utcDayOf(window.from), utcDayOf(lastDay));

    const byPlacement = new Map<AdFreeConversionRow['placement'], AdFreeConversionRow>();
    const rowFor = (placement: AdFreeConversionRow['placement']): AdFreeConversionRow => {
      const existing = byPlacement.get(placement);
      if (existing !== undefined) return existing;
      const created: AdFreeConversionRow = {
        placement,
        impressions: placement === 'unknown' ? 0 : (impressions.get(placement) ?? 0),
        conversions: 0,
        rate: null,
        revenue: [],
      };
      byPlacement.set(placement, created);
      return created;
    };
    for (const placement of impressions.keys()) rowFor(placement);
    for (const row of rows) {
      const placement = PLACEMENTS.has(row.placement) ? (row.placement as AdPlacement) : 'unknown';
      const entry = rowFor(placement);
      byPlacement.set(placement, {
        ...entry,
        conversions: entry.conversions + Number(row.conversions),
        revenue: [
          ...entry.revenue,
          { currency: row.currency as CurrencyCode, amount: Number(row.amount) },
        ],
      });
    }

    const placements = [...byPlacement.values()]
      .map((entry): AdFreeConversionRow => ({
        placement: entry.placement,
        impressions: entry.impressions,
        conversions: entry.conversions,
        rate: adFreeConversionRate(entry.conversions, entry.impressions),
        revenue: entry.revenue,
      }))
      .toSorted((a, b) => orderOf(a.placement) - orderOf(b.placement));
    const totalImpressions = placements.reduce((sum, entry) => sum + entry.impressions, 0);
    const totalConversions = placements.reduce((sum, entry) => sum + entry.conversions, 0);
    return {
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      placements,
      totals: {
        impressions: totalImpressions,
        conversions: totalConversions,
        rate: adFreeConversionRate(totalConversions, totalImpressions),
      },
    };
  }
}

/** Ledger metadata for an attributed upgrade; empty when there is no prompt. */
export function adPromptMetadata(prompt: ClaimedAdPrompt | null): Record<string, string> {
  return prompt === null
    ? {}
    : {
        [AD_PROMPT_METADATA.id]: prompt.promptId,
        [AD_PROMPT_METADATA.placement]: prompt.placement,
      };
}

function orderOf(placement: AdFreeConversionRow['placement']): number {
  const index = (AD_PLACEMENTS as readonly string[]).indexOf(placement);
  return index === -1 ? AD_PLACEMENTS.length : index;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
