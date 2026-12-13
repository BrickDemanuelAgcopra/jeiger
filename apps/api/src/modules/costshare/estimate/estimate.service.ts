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
 * - **`qty` is the Theme product's own quantity** (`event_themes.quantity`,
 *   1 until the organizer sets it; TASK-230, PRD §12 q1343, replacing q238's
 *   "counts once").
 * - **The organizer's other costs are added** to the venue and the products
 *   (`event_cost_shares.other_cost_minor`, TASK-230): the total the shares
 *   apply to is `estimateTotalMinor`.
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

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  estimateTotalMinor,
  type CostEstimate,
  type EstimateLine,
  type VenuePricing,
} from '@jeiger/contracts';

import { ProductRejectedError, ProductService } from '../../business/products/product.service.js';
import { VenueService } from '../../business/venue/venue.service.js';
import type { NegotiationSnapshot } from '../../event/negotiation/event-negotiation.port.js';
import {
  VENUE_BOOKING_FACTS,
  type VenueBookingFactsPort,
} from '../../restaurant/venue-booking-facts.port.js';

/** A theme product's price as the listing states it, or why there is none. */
export type ProductPrice =
  | {
      readonly productId: string;
      readonly priceMinor: number | null;
      readonly currency: string;
      /** TASK-230: how many the event needs. */
      readonly quantity: number;
    }
  | { readonly productId: string; readonly quantity: number; readonly unavailable: true };

export interface EstimateInputs {
  readonly currency: string;
  readonly partySize: number;
  readonly venue: {
    readonly businessId: string;
    readonly pricing: VenuePricing | null;
    /**
     * TASK-241d: the venue's court charge for this event's booking. When there
     * is one it *is* the venue line (prod walk, 2026-11-22: the line read
     * $0.00 beside a $40 court payment), replacing the general price list.
     */
    readonly court?: { readonly amountMinor: number; readonly currency: string } | null;
  } | null;
  readonly products: readonly ProductPrice[];
  readonly overrideMinor: number | null;
  /** TASK-230: the organizer's costs beyond the venue and the products. */
  readonly otherCostMinor: number | null;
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
    otherCostMinor: inputs.otherCostMinor,
    effectiveMinor: estimateTotalMinor(computedMinor, inputs.otherCostMinor, inputs.overrideMinor),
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
  const court = venue.court ?? null;
  if (court !== null) {
    return court.currency === currency
      ? {
          ...base,
          unitMinor: null,
          subtotalMinor: court.amountMinor,
          currency: court.currency,
          excluded: null,
        }
      : {
          ...base,
          unitMinor: null,
          subtotalMinor: null,
          currency: court.currency,
          excluded: 'currency_mismatch',
        };
  }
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
  const base = { kind: 'product' as const, refId: product.productId, quantity: product.quantity };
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
    subtotalMinor: product.priceMinor * product.quantity,
    currency: product.currency,
    excluded: null,
  };
}

@Injectable()
export class EstimateService {
  constructor(
    private readonly products: ProductService,
    private readonly venues: VenueService,
    @Optional() @Inject(VENUE_BOOKING_FACTS) private readonly bookings?: VenueBookingFactsPort,
  ) {}

  /** Gather the listings' prices for this event and compute. */
  async estimate(
    event: NegotiationSnapshot,
    overrideMinor: number | null,
    otherCostMinor: number | null,
  ): Promise<CostEstimate> {
    const partySize =
      1 +
      event.participants.filter(
        (participant) =>
          participant.status !== 'Rejected' &&
          (participant.userId === null || participant.userId !== event.organizerUserId),
      ).length;

    const [venuePricing, court, products] = await Promise.all([
      event.venueBusinessId === null ? null : this.venues.pricingOf(event.venueBusinessId),
      event.venueBusinessId === null ? null : this.courtOf(event.eventId, event.venueBusinessId),
      Promise.all(
        event.themeProductIds.map(async (productId) =>
          this.priceOf(
            productId,
            event.themeQuantities.get(productId) ?? 1,
            event.themeVariants?.get(productId),
          ),
        ),
      ),
    ]);

    return computeEstimate({
      currency: event.currency,
      partySize,
      venue:
        event.venueBusinessId === null
          ? null
          : { businessId: event.venueBusinessId, pricing: venuePricing, court },
      products,
      overrideMinor,
      otherCostMinor,
    });
  }

  /** The court charge of the event's live booking at this venue; `null` on any doubt. */
  private async courtOf(
    eventId: string,
    businessId: string,
  ): Promise<{ readonly amountMinor: number; readonly currency: string } | null> {
    try {
      const fact = await this.bookings?.bookingFor(eventId);
      if (fact == null || fact.businessId !== businessId) return null;
      if (fact.status !== 'held' && fact.status !== 'accepted') return null;
      return fact.court ?? null;
    } catch {
      return null;
    }
  }

  private async priceOf(
    productId: string,
    quantity: number,
    variantId?: string,
  ): Promise<ProductPrice> {
    try {
      const row = await this.products.getPublic(productId);
      // TASK-294: a Theme naming a combination is priced at its own price; one
      // since archived falls back to the product's ("from") price.
      const variant =
        variantId === undefined ? undefined : await this.products.activeVariant(row.id, variantId);
      const priceMinor =
        variant !== undefined && variant.priceMinor !== null
          ? variant.priceMinor
          : row.priceMinor === null
            ? null
            : Number(row.priceMinor);
      return {
        productId,
        priceMinor,
        currency: row.currency,
        quantity,
      };
    } catch (error) {
      if (error instanceof ProductRejectedError) return { productId, quantity, unavailable: true };
      throw error;
    }
  }
}
