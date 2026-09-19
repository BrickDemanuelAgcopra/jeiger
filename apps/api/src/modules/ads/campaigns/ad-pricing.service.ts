/**
 * The three numbers a campaign is priced against, each from where it lives
 * (P79; feature map §39 "CPC floors/ceilings", "low daily minimum"; ADR-087):
 *
 * - **the currency** a region's campaigns are priced in — `ads.budget_limits`
 *   names it, else `locale.default_currency`, so a draft can be written in a
 *   region nobody has priced yet;
 * - **the daily budget bounds** — `ads.budget_limits`, no default: a campaign
 *   cannot be *submitted* where nobody has said what a day may cost (q506);
 * - **the floor and ceiling** of a bid — the `min` and `max` of the winning
 *   `fee_schedule` row on `ad_cpc` or `ad_cpm` (q508), resolved through
 *   `FEE_ENGINE`. No row is no bound; a row in another currency is a
 *   configuration error the bid is refused over, never converted.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AdBidModel, AdBudgetLimits, CurrencyCode } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import { AdsRejectedError } from '../ads.errors.js';

export interface BidBounds {
  readonly floorMinor: number | null;
  readonly ceilingMinor: number | null;
}

@Injectable()
export class AdPricingService {
  private readonly logger = new Logger(AdPricingService.name);

  constructor(
    private readonly config: ConfigStore,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
  ) {}

  async currencyFor(region: string | null): Promise<CurrencyCode> {
    const scope = region === null ? {} : { region };
    const limits = await this.budgetLimitsOrNull(region);
    return limits?.currency ?? (await this.config.get('locale.default_currency', scope));
  }

  async budgetLimitsOrNull(region: string | null): Promise<AdBudgetLimits | null> {
    try {
      return await this.config.get('ads.budget_limits', region === null ? {} : { region });
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }

  /** @throws AdsRejectedError `unconfigured`, `currency_mismatch`, `budget_out_of_range` */
  async assertBudget(
    region: string | null,
    currency: string,
    dailyBudgetMinor: number,
  ): Promise<void> {
    const limits = await this.budgetLimitsOrNull(region);
    if (limits === null) {
      throw new AdsRejectedError(
        'unconfigured',
        'Advertising budgets are not priced in this region yet.',
        { key: 'ads.budget_limits' },
      );
    }
    if (limits.currency !== currency) {
      throw new AdsRejectedError(
        'currency_mismatch',
        `Campaigns here are priced in ${limits.currency}; this one is in ${currency}.`,
      );
    }
    if (dailyBudgetMinor < limits.minDailyMinor || dailyBudgetMinor > limits.maxDailyMinor) {
      throw new AdsRejectedError(
        'budget_out_of_range',
        'The daily budget is outside what this region allows.',
        { minDailyMinor: limits.minDailyMinor, maxDailyMinor: limits.maxDailyMinor },
      );
    }
  }

  /**
   * The floor and ceiling for a bid model, or `null` when the schedule prices
   * it in another currency (the bid cannot be judged, so it is not eligible).
   * Never throws otherwise: `FEE_ENGINE` fails open to "no bound".
   */
  async boundsFor(
    bidModel: AdBidModel,
    region: string | null,
    currency: string,
    at: Date,
  ): Promise<BidBounds | null> {
    try {
      const resolved = await this.fees.resolveFee(
        {
          stream: bidModel === 'cpc' ? 'ad_cpc' : 'ad_cpm',
          ...(region === null ? {} : { region }),
          at,
        },
        0,
        currency,
      );
      return { floorMinor: resolved.row?.min ?? null, ceilingMinor: resolved.row?.max ?? null };
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        this.logger.warn(`${error.message} — ${bidModel} bids in ${currency} are not eligible`);
        return null;
      }
      throw error;
    }
  }

  /** @throws AdsRejectedError `currency_mismatch`, `bid_below_floor` */
  async assertBid(
    bidModel: AdBidModel,
    bidMinor: number,
    region: string | null,
    currency: string,
    at: Date,
  ): Promise<void> {
    const bounds = await this.boundsFor(bidModel, region, currency, at);
    if (bounds === null) {
      throw new AdsRejectedError(
        'currency_mismatch',
        `Bids are not priced in ${currency} here yet.`,
      );
    }
    if (bounds.floorMinor !== null && bidMinor < bounds.floorMinor) {
      throw new AdsRejectedError(
        'bid_below_floor',
        'The bid is below the minimum for this region.',
        {
          floorMinor: bounds.floorMinor,
          ceilingMinor: bounds.ceilingMinor,
        },
      );
    }
  }
}
