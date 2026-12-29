/**
 * Record a click-out (TASK-339 · `MON-6`, PRD §12 q1519): somebody followed a
 * listing's booking link to another site.
 *
 * **Sends no session** — the route takes none and the record names nobody
 * (`fetchVoid`, not `api`, so there is no token to refresh either). The link
 * the person follows is the one the listing's own read already gave the
 * screen; the API records and never redirects, so a count that could not be
 * written cannot keep anybody from the link, and this never throws.
 *
 * One token per link per screen visit: a double tap, or a second tap after
 * coming back from the browser, records one click.
 */

import { useCallback, useRef } from 'react';
import * as Crypto from 'expo-crypto';
import { ClickOutWriteSchema, type OutboundClickKind } from '@jeiger/contracts';

import { fetchVoid } from './http';

export async function recordClickOut(
  businessId: string,
  kind: OutboundClickKind,
  token: string,
): Promise<void> {
  const body = ClickOutWriteSchema.safeParse({ kind, surface: 'phone', token });
  if (!body.success) return;
  try {
    await fetchVoid({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/click-outs`,
      body: body.data,
    });
  } catch {
    // Not recorded. The person is already on their way.
  }
}

/**
 * The count for one link on one screen. Call the returned function when the
 * link is followed; it is not awaited, and the token it makes at the first tap
 * is reused for every later one (Hermes has no `crypto.randomUUID`, hence
 * `expo-crypto`).
 */
export function useClickOut(
  businessId: string | null | undefined,
  kind: OutboundClickKind,
): () => void {
  const token = useRef<string | null>(null);
  return useCallback(() => {
    if (businessId === null || businessId === undefined) return;
    token.current ??= Crypto.randomUUID();
    void recordClickOut(businessId, kind, token.current);
  }, [businessId, kind]);
}
