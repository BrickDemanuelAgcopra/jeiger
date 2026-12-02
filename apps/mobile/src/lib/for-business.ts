/**
 * Where a merchant goes from the phone (TASK-252 · PRD §12 q1480; `AUTH-1`, `BIZ-2`).
 *
 * The business dashboard is web-only (PDD §16), so the phone hands a merchant
 * to the consumer site's `/for-business` — which links the dashboard's sign-up
 * and sign-in for the deployment it is served by — and an owner to the web
 * claim form for their listing. No business origin is needed in this bundle.
 */

import * as WebBrowser from 'expo-web-browser';

import { siteBaseUrl } from '@/lib/env';

/** `https://jeiger.com/for-business` for this build's deployment. */
export function forBusinessUrl(): string {
  return `${siteBaseUrl()}/for-business`;
}

/** The web claim form for one listing (`/biz/claim?businessId=`). */
export function claimListingUrl(businessId: string): string {
  return `${siteBaseUrl()}/biz/claim?businessId=${encodeURIComponent(businessId)}`;
}

/** Open a page of the consumer site in the in-app browser. */
export async function openOnSite(url: string): Promise<void> {
  await WebBrowser.openBrowserAsync(url);
}
