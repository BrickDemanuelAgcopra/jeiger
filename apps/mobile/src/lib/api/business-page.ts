/**
 * What a listing's page carries beyond the listing itself, read for the
 * phone's listing screen (TASK-328 · `PAGE-2`, TASK-336 · `ADS-5`,
 * TASK-338 · `PAY-4`).
 *
 * Three public reads, each one section or one link of a screen: the
 * portfolio's published albums, what the listing sells as vouchers, and the
 * brand it is one location of. **None of them throws** — the name, the address
 * and the phone number are why somebody opened the screen, and a failed extra
 * draws nothing.
 *
 * The portfolio answers `{ items: [] }` when the owner's plan no longer
 * carries it: the albums are kept and simply not shown, which is an empty
 * section, not a refusal (ADR-090 §2).
 */

import {
  PortfolioAlbumListSchema,
  type ListingOrganization,
  type PortfolioAlbum,
  type VoucherOnSale,
} from '@jeiger/contracts';

import { api } from './client';
import { listingOrganization } from './organization-page';
import { vouchersOnSale } from './vouchers';

/** A listing's published albums, in its own order; empty for any failure. */
export async function publishedPortfolio(idOrSlug: string): Promise<readonly PortfolioAlbum[]> {
  try {
    const read = await api(
      { path: `/businesses/${encodeURIComponent(idOrSlug)}/portfolio` },
      PortfolioAlbumListSchema,
    );
    return read.items;
  } catch {
    return [];
  }
}

export interface ListingExtras {
  /** Whether there is a portfolio to open. */
  readonly hasPortfolio: boolean;
  /** Deals and gift certificates on sale; empty while vouchers are closed. */
  readonly onSale: readonly VoucherOnSale[];
  /** The brand this listing is one location of, when it has others. */
  readonly brand: ListingOrganization | null;
}

export const NO_LISTING_EXTRAS: ListingExtras = { hasPortfolio: false, onSale: [], brand: null };

/** All three, in parallel. Never throws. */
export async function listingExtras(listing: {
  readonly id: string;
  readonly slug: string;
}): Promise<ListingExtras> {
  try {
    const [albums, onSale, brand] = await Promise.all([
      publishedPortfolio(listing.slug),
      vouchersOnSale(listing.id),
      listingOrganization(listing.id),
    ]);
    return { hasPortfolio: albums.length > 0, onSale, brand };
  } catch {
    return NO_LISTING_EXTRAS;
  }
}
