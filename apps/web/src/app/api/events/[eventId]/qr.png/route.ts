/**
 * `GET /api/events/:eventId/qr.png` — the event's share QR as a download
 * (TASK-174 · `EVT-13`; PRD §12 q1282). See `lib/server/event-share-qr.ts`.
 */

import { shareQrResponse } from '@/lib/server/event-share-qr';

export async function GET(
  _request: Request,
  context: { readonly params: Promise<{ eventId: string }> },
): Promise<Response> {
  const { eventId } = await context.params;
  return shareQrResponse(eventId, 'png');
}
