/**
 * The estimated cost (`CS-3`; PDD §8.3, ADR-009 q4).
 *
 * > Estimated cost = `venue_pricing(event) + Σ product.price × qty`; organizer
 * > overrides are stored alongside the computed value for analytics.
 *
 * **Prices are the listings'.** The venue's `venue_pricing_json` and each theme
 * product's `price_minor` are read from `modules/business` at the moment of
 * computing — never from the request. A client can *override* the total; it
 * cannot restate a price.
 *
 * ## What PDD §8.3 leaves open, and what this does (ADR-053 §5, PRD §12 q238)
 *
 * - **The venue part** is `flat + perPerson × partySize`, raised to
 *   `minimumSpend` when the venue sets one. `partySize` is the organizer plus
 *   every participant who has not rejected — the count `EVENT_BOOKINGS` gives
 *   a booking, so the venue is quoted for the party it will be asked to seat.
 * - **`qty` is 1 per theme product**, the quantity P44's pre-order uses (q228).
 * - **A line that cannot be priced is shown, not guessed.** A product with no
 *   price, one that is no longer public, a venue with no price list, or a price
 *   in another currency than the event's is a line with `excluded` set and no
 *   subtotal; the total is the sum of the rest and `complete` is `false`. There
 *   is no exchange rate in JEIGER, and a total that silently converted one
 *   would be a number nobody agreed to.
 *
 * Pure in the arithmetic (`computeEstimate`), which is what the tests pin; the
 * service only gathers the prices.
 */

import { Injectable } from '@nestjs/common';
import type { CostEstimate, EstimateLine, VenuePricing } from '@jeiger/contracts';

import { ProductRejectedError, ProductService } from '../../business/products/product.service.js';
import { VenueService } from '../../business/venue/venue.service.js';
import type { NegotiationSnapshot } from '../../event/negotiation/event-negotiation.port.js';

/** A theme product's price as the listing states it, or why there is none. */
export type ProductPrice =
  | {
      readonly productId: string;
      readonly priceMinor: number | null;
      readonly currency: string;
    }
  | { readonly productId: string; readonly unavailable: true };

export interface EstimateInputs {
  readonly currency: string;
  readonly partySize: number;
  readonly venue: { readonly businessId: string; readonly pricing: VenuePricing | null } | null;
  readonly products: readonly ProductPrice[];
  readonly overrideMinor: number | null;
}

export function computeEstimate(inputs: EstimateInputs): CostEstimate {
  const lines: EstimateLine[] = [];

  if (inputs.venue !== null) lines.push(venueLine(inputs.venue, inputs.currency, inputs.partySize));
  for (const product of inputs.products) lines.push(productLine(product, inputs.currency));

  const computedMinor = lines.reduce((sum, line) => sum + (line.subtotalMinor ?? 0), 0);
  if (!Number.isSafeInteger(computedMinor)) {
    throw new RangeError(`estimate total ${computedMinor} is not a safe integer`);
  }
  return {
    currency: inputs.currency,
    computedMinor,
    complete: lines.every((line) => line.excluded === null),
    overrideMinor: inputs.overrideMinor,
    effectiveMinor: inputs.overrideMinor ?? computedMinor,
    lines,
  };
}

function venueLine(
  venue: NonNullable<EstimateInputs['venue']>,
  currency: string,
  partySize: number,
): EstimateLine {
  const base = {
    kind: 'venue' as const,
    refId: venue.businessId,
    quantity: partySize,
  };
  const pricing = venue.pricing;
  if (pricing === null) {
    return { ...base, unitMinor: null, subtotalMinor: null, currency: null, excluded: 'unpriced' };
  }
  const flat = pricing.flat ?? null;
  const perPerson = pricing.perPerson ?? null;
  const minimumSpend = pricing.minimumSpend ?? null;
  if (flat === null && perPerson === null && minimumSpend === null) {
    return {
      ...base,
      unitMinor: null,
      subtotalMinor: null,
      currency: pricing.currency,
      excluded: 'unpriced',
    };
  }
  if (pricing.currency !== currency) {
    return {
      ...base,
      unitMinor: perPerson,
      subtotalMinor: null,
      currency: pricing.currency,
      excluded: 'currency_mismatch',
    };
  }
  const subtotal = Math.max((flat ?? 0) + (perPerson ?? 0) * partySize, minimumSpend ?? 0);
  return {
    ...base,
    unitMinor: perPerson,
    subtotalMinor: subtotal,
    currency: pricing.currency,
    excluded: null,
  };
}

function productLine(product: ProductPrice, currency: string): EstimateLine {
  const base = { kind: 'product' as const, refId: product.productId, quantity: 1 };
  if ('unavailable' in product) {
    return {
      ...base,
      unitMinor: null,
      subtotalMinor: null,
      currency: null,
      excluded: 'unavailable',
    };
  }
  if (product.priceMinor === null) {
    return {
      ...base,
      unitMinor: null,
      subtotalMinor: null,
      currency: product.currency,
      excluded: 'unpriced',
    };
  }
  if (product.currency !== currency) {
    return {
      ...base,
      unitMinor: product.priceMinor,
      subtotalMinor: null,
      currency: product.currency,
      excluded: 'currency_mismatch',
    };
  }
  return {
    ...base,
    unitMinor: product.priceMinor,
    subtotalMinor: product.priceMinor,
    currency: product.currency,
    excluded: null,
  };
}

@Injectable()
export class EstimateService {
  constructor(
    private readonly products: ProductService,
    private readonly venues: VenueService,
  ) {}

  /** Gather the listings' prices for this event and compute. */
  async estimate(event: NegotiationSnapshot, overrideMinor: number | null): Promise<CostEstimate> {
    const partySize =
      1 +
      event.participants.filter(
        (participant) =>
          participant.status !== 'Rejected' &&
          (participant.userId === null || participant.userId !== event.organizerUserId),
      ).length;

    const [venuePricing, products] = await Promise.all([
      event.venueBusinessId === null ? null : this.venues.pricingOf(event.venueBusinessId),
      Promise.all(event.themeProductIds.map(async (productId) => this.priceOf(productId))),
    ]);

    return computeEstimate({
      currency: event.currency,
      partySize,
      venue:
        event.venueBusinessId === null
          ? null
          : { businessId: event.venueBusinessId, pricing: venuePricing },
      products,
      overrideMinor,
    });
  }

  private async priceOf(productId: string): Promise<ProductPrice> {
    try {
      const row = await this.products.getPublic(productId);
      return {
        productId,
        priceMinor: row.priceMinor === null ? null : Number(row.priceMinor),
        currency: row.currency,
      };
    } catch (error) {
      if (error instanceof ProductRejectedError) return { productId, unavailable: true };
      throw error;
    }
  }
}
