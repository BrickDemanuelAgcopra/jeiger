/**
 * The Certified Partner Program's public half on the phone (TASK-106h ·
 * `MON-3`; feature map §39 "fair-price estimate"; ADR-162) — the twin of the
 * web's `fairPriceEstimates` in `lib/server/business.ts`.
 *
 * `GET /certified-programs/:id/estimates?region=` answers an **open** program's
 * typical price ranges in one country, naming no member. A program that is not
 * open is a 404 and any other failure is the same to a reader: the ranges are
 * one section of a listing, and a listing without them is still a listing — so
 * every failure is `null` (a missing section, P56), and the answer is parsed
 * with the contracts wire schema, never cast.
 */

import {
  FairPriceEstimatesSchema,
  fairPricesShown,
  type CertifiedProgramBadge,
  type FairPriceEstimates,
} from '@jeiger/contracts';

import { api } from './client';

/** One open program's ranges for `region`; `null` for a 404 and any failure. */
export async function fairPriceEstimates(
  programId: string,
  region: string,
): Promise<FairPriceEstimates | null> {
  try {
    return await api(
      {
        path: `/certified-programs/${encodeURIComponent(programId)}/estimates?region=${encodeURIComponent(region)}`,
      },
      FairPriceEstimatesSchema,
    );
  } catch {
    return null;
  }
}

/**
 * The fair-price blocks a listing shows: each program it is certified in, read
 * for the listing's region — where the job is done and the currency it is
 * priced in (`listing.region`, never the address). No region, no ranges; a
 * program with none for this country drops out (contracts' `fairPricesShown`,
 * the web's rule). Never throws.
 */
export async function listingFairPrices(listing: {
  readonly certifiedPrograms: readonly CertifiedProgramBadge[];
  readonly region: string | null;
}): Promise<FairPriceEstimates[]> {
  const { region } = listing;
  if (region === null || listing.certifiedPrograms.length === 0) return [];
  return fairPricesShown(
    await Promise.all(
      listing.certifiedPrograms.map(async (program) =>
        fairPriceEstimates(program.programId, region),
      ),
    ),
  );
}
