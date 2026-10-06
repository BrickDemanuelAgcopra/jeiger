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
 * Pure and free of `server-only`, so the codec is unit-tested on its own; the
 * value is never read by script (the cookie is `HttpOnly`).
 */

import { IdSchema } from '@jeiger/contracts';

/** The most clicks one browser keeps; the oldest is dropped first. */
export const MAX_KEPT_CLICKS = 10;

export interface KeptClick {
  readonly clickId: string;
  /** When the click's cookie window closes, in epoch milliseconds. */
  readonly expiresAt: number;
}

/** `<click id>.<expiry in epoch seconds>`, comma-separated. */
const ENTRY = /^([0-9a-f-]{36})\.(\d{1,12})$/u;

/** The kept clicks in a cookie value, open windows only; anything unreadable is dropped. */
export function parseKeptClicks(value: string | undefined, now: number): readonly KeptClick[] {
  if (value === undefined || value.length === 0 || value.length > 2_000) return [];
  const kept: KeptClick[] = [];
  for (const entry of value.split(',')) {
    const match = ENTRY.exec(entry);
    if (match === null) continue;
    const [, clickId = '', seconds = ''] = match;
    if (!IdSchema.safeParse(clickId).success) continue;
    const expiresAt = Number(seconds) * 1_000;
    if (expiresAt > now && !kept.some((click) => click.clickId === clickId)) {
      kept.push({ clickId, expiresAt });
    }
  }
  return kept.slice(-MAX_KEPT_CLICKS);
}

/** Add a click (moved to the end if already kept), dropping closed windows and the oldest past the cap. */
export function keepClick(
  kept: readonly KeptClick[],
  click: KeptClick,
  now: number,
): readonly KeptClick[] {
  if (!IdSchema.safeParse(click.clickId).success || click.expiresAt <= now) return kept;
  return [
    ...kept.filter((entry) => entry.clickId !== click.clickId && entry.expiresAt > now),
    { clickId: click.clickId, expiresAt: Math.floor(click.expiresAt / 1_000) * 1_000 },
  ].slice(-MAX_KEPT_CLICKS);
}

export function serializeKeptClicks(kept: readonly KeptClick[]): string {
  return kept.map((click) => `${click.clickId}.${Math.floor(click.expiresAt / 1_000)}`).join(',');
}

/** The cookie's `Max-Age`: until the last window closes, whole seconds, at least one. */
export function keptClicksMaxAge(kept: readonly KeptClick[], now: number): number {
  const last = Math.max(...kept.map((click) => click.expiresAt), now);
  return Math.max(1, Math.ceil((last - now) / 1_000));
}
