/**
 * Where a listing's further screens live on the phone (TASK-328, TASK-336,
 * TASK-338). Each path is the consumer site's own, so a link somebody shares
 * or a push carries opens the same thing on both: `/biz/:slug/portfolio`,
 * `/biz/:slug/vouchers`, `/vouchers`, `/brands/:organizationId`.
 */

import type { Href } from 'expo-router';

/** A person's own vouchers, with what is left on each and the code for the counter. */
export const MY_VOUCHERS_PATH = '/vouchers' satisfies Href;

/** A listing's past work. */
export function businessPortfolioPath(slug: string): Href {
  return `/biz/${encodeURIComponent(slug)}/portfolio`;
}

/** What a listing sells as deals and gift certificates. */
export function businessVouchersPath(slug: string): Href {
  return `/biz/${encodeURIComponent(slug)}/vouchers`;
}

/** A brand's page and its locations. */
export function brandPath(organizationId: string): Href {
  return `/brands/${encodeURIComponent(organizationId)}`;
}

/** Expo Router hands a repeated parameter over as an array; the first is the one. */
export function firstParam(value: string | string[] | undefined): string | undefined {
  const one = Array.isArray(value) ? value[0] : value;
  return one === undefined || one.length === 0 ? undefined : one;
}
