/**
 * `POST /me/location/fixes` — the device's GPS fix (P70 · `GEO-3`; P73 on the phone).
 *
 * **Spoof detection only** (PRD §12 q418): the fix is compared with the
 * connection's IP location and the previous fix, and a fix that looks spoofed
 * opens a Trust & Safety case. It does not move where a dater appears — that is
 * the profile's home location or the Travel Mode destination. The answer is the
 * same receipt whatever the server found, so there is nothing to show.
 */

import { GpsFixSchema, LocationFixReceiptSchema, type GpsFix } from '@jeiger/contracts';

import { api } from './client';

export async function reportLocationFix(fix: GpsFix): Promise<void> {
  const body = GpsFixSchema.parse(fix);
  await api({ method: 'POST', path: '/me/location/fixes', body }, LocationFixReceiptSchema);
}
