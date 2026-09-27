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
 */

import type { Route } from 'next';
import { notFound, redirect } from 'next/navigation';
import { IdSchema } from '@jeiger/contracts';

export default async function BusinessByIdPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<never> {
  const { businessId } = await params;
  if (!IdSchema.safeParse(businessId).success) notFound();
  redirect(`/biz/${encodeURIComponent(businessId)}` as Route);
}
