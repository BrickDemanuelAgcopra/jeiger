/**
 * The affiliate clicks this browser keeps until its visitor signs in
 * (TASK-106p · `MON-4`; ADR-164 §3, PRD §12 q1109).
 *
 * Following a link (`/a/<code>`) records a click on the API and answers its
 * id and the instant its cookie window closes. A purchase is made by an
 * account, so only a **claimed** click can credit one: the id waits in an
 * `HttpOnly` cookie (`AFFILIATE_CLICKS_COOKIE`) and is claimed when a session
 * is written here (`claimKeptClicks`).
 *
 * ## Several clicks, not the last one
 *
 * Attribution picks the last valid click **that covers the purchase** — a
 * product link covers that product, a venue link anything the business sells
 * (`affiliateVerdictOf`). Keeping only the latest click would lose an earlier
 * one for a different product, so the cookie keeps up to
 * {@link MAX_KEPT_CLICKS}, newest last, each with its own window, and drops a
 * click whose window has closed (a closed window cannot be claimed anyway).
 *
 * Pure and free of `server-only`; the codec itself is contracts' (TASK-106s),
 * and the value is never read by script (the cookie is `HttpOnly`).
 */

import {
  MAX_KEPT_AFFILIATE_CLICKS,
  keepAffiliateClick,
  parseKeptAffiliateClicks,
  serializeKeptAffiliateClicks,
  type KeptAffiliateClick,
} from '@jeiger/contracts';

/*
 * The codec moved to contracts at TASK-106s: the phone keeps the same list in
 * its secure store, and a second copy of the cap or the re-follow rule would
 * keep different clicks on the two surfaces. The old names stay.
 */
export const MAX_KEPT_CLICKS = MAX_KEPT_AFFILIATE_CLICKS;
export type KeptClick = KeptAffiliateClick;
export const parseKeptClicks = parseKeptAffiliateClicks;
export const keepClick = keepAffiliateClick;
export const serializeKeptClicks = serializeKeptAffiliateClicks;

/** The cookie's `Max-Age`: until the last window closes, whole seconds, at least one. */
export function keptClicksMaxAge(kept: readonly KeptClick[], now: number): number {
  const last = Math.max(...kept.map((click) => click.expiresAt), now);
  return Math.max(1, Math.ceil((last - now) / 1_000));
}
