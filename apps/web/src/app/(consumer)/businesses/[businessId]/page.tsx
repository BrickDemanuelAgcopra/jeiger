/**
 * `/businesses/:id` — where a sponsored unit promoting a listing points
 * (TASK-094a · `ADS-1`).
 *
 * `adDestinationOf` in `@jeiger/contracts` names one path per subject for every
 * surface, and `/businesses/:id` is that path for a listing, while this app's
 * listing page is `/biz/:slug`. The page there reads `GET /businesses/:idOrSlug`,
 * so an id is already a key it understands: this route only moves the visitor
 * to it, keeping the ad's link a page that exists (q541's lesson: a link the
 * API writes is a contract with a route).
 *
 * An organization's sponsored link carries its unit's id (`?jeiger_unit=`,
 * q987), and the move keeps it: the listing's Website link hands it on.
 */

import type { Route } from 'next';
import { notFound, redirect } from 'next/navigation';
import { AD_UNIT_PARAM, adUnitParamOf, IdSchema, withAdUnit } from '@jeiger/contracts';

export default async function BusinessByIdPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<never> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  if (!IdSchema.safeParse(businessId).success) notFound();
  const unit = adUnitParamOf(query[AD_UNIT_PARAM]);
  redirect(withAdUnit(`/biz/${encodeURIComponent(businessId)}`, unit) as Route);
}
