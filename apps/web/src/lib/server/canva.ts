/**
 * Design with Canva on the web (TASK-177 · `EVT-18`; PRD §12 q1269, q1286):
 * whether the signed-in host can use it. Asked only after
 * `gateAll(['canva.design'])` allowed it (the same `can()` decision the API's
 * `@Requires` makes). `null` hides it — Canva unavailable (no client id, no
 * secret, a redirect URI not allow-listed), signed out, or the API not
 * answering.
 * The web never holds a Canva token or the client secret.
 */

import { CanvaStatusSchema, type CanvaStatus } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function canvaStatus(): Promise<CanvaStatus | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const payload = await apiFetch<unknown>({
      path: '/me/canva',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = CanvaStatusSchema.safeParse(payload);
    return parsed.success && parsed.data.available ? parsed.data : null;
  } catch {
    return null;
  }
}
