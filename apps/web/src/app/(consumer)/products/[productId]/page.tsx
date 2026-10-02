/**
 * `/products/:id` — where a sponsored unit promoting a product points
 * (TASK-094a · `ADS-1`), and the path the iOS association already claims.
 *
 * No product detail page exists on the web: the masonry opens a product on its
 * business's products tab, anchored at the product (`HOME-*` and `BIZ-*` name
 * no detail page). A sponsored link's unit id (`?jeiger_unit=`, q987) is kept. So this route asks the public `GET /products/:id` which
 * listing the product belongs to and moves the visitor there — the same place a
 * masonry card opens. A product that is not live is `notFound()`.
 */

import type { Route } from 'next';
import { notFound, redirect } from 'next/navigation';
import { AD_UNIT_PARAM, adUnitParamOf, IdSchema, withAdUnit } from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

/** The two fields this route needs out of the public product. */
const ProductLocationSchema = z.object({ businessId: IdSchema, slug: z.string().min(1) });

export default async function ProductByIdPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ productId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<never> {
  const [{ productId }, query] = await Promise.all([params, searchParams]);
  const unit = adUnitParamOf(query[AD_UNIT_PARAM]);
  if (!IdSchema.safeParse(productId).success) notFound();

  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      path: `/products/${encodeURIComponent(productId)}`,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const product = ProductLocationSchema.safeParse(payload);
  if (!product.success) notFound();

  redirect(
    withAdUnit(
      `/biz/${encodeURIComponent(product.data.businessId)}/products#${encodeURIComponent(product.data.slug)}`,
      unit,
    ) as Route,
  );
}
