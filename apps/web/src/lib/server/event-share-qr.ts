/**
 * The event's share QR, fetched from the API as the viewer (TASK-174 ·
 * `EVT-13`; PRD §12 q1282).
 *
 * The API draws it — `notification.web_base_url` + `/events/<id>`, never a
 * token — for whoever may see the event while `event_share_qr` is on, and
 * answers 404 otherwise. The web's two routes (`/api/events/:id/qr.svg`,
 * `/qr.png`) stream it as a download, with the session the browser holds;
 * the event page asks first, with the same session, whether to draw it.
 */

import { IdSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export type ShareQrFormat = 'svg' | 'png';

const TYPES: Readonly<Record<ShareQrFormat, string>> = {
  svg: 'image/svg+xml',
  png: 'image/png',
};

/** The QR's bytes, or `null` when there is none for this viewer. */
export async function eventShareQr(
  eventId: string,
  format: ShareQrFormat,
): Promise<ArrayBuffer | null> {
  if (!IdSchema.safeParse(eventId).success) return null;
  const token = await accessToken();
  try {
    const answer = await rawApiFetch({
      path: `/events/${encodeURIComponent(eventId)}/qr.${format}`,
      ...(token === undefined ? {} : { accessToken: token }),
      forward: await forwardedFromHeaders(),
    });
    if (!answer.ok || answer.headers.get('content-type')?.startsWith(TYPES[format]) !== true) {
      return null;
    }
    return await answer.arrayBuffer();
  } catch {
    return null;
  }
}

/** A download of the QR, or a 404. */
export async function shareQrResponse(eventId: string, format: ShareQrFormat): Promise<Response> {
  const bytes = await eventShareQr(eventId, format);
  if (bytes === null) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  return new Response(bytes, {
    headers: {
      'Content-Type': TYPES[format],
      'Content-Disposition': `attachment; filename="event-qr.${format}"`,
      'Cache-Control': 'private, max-age=600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
