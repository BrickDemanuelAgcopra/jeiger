/**
 * `GET /api/events/:eventId/preview-image` — the 1200×630 picture a shared
 * `/events/:id` link unfurls with (TASK-170 · `EVT-13`; PRD §12 q1267).
 *
 * A route rather than the `opengraph-image` file convention, because that
 * convention adds `og:image` to **every** event page — a private one, and one
 * while `event_link_previews` is off — and the switch must decide whether a
 * page declares a preview at all (`lib/event-preview.ts`).
 *
 * Everything it draws is what a signed-out visitor may already see: the flag's
 * anonymous answer and the event's **public** view (no session is read or
 * sent). The cover itself is drawn by the API (`GET /events/:id/preview-image`:
 * its variants are WebP, which this renderer cannot decode, and it reads them
 * from storage rather than over the network); without one, the title over the
 * brand's fill. Anything else is a 404, which a crawler reads as "no image".
 */

import { ImageResponse } from 'next/og';
import { NextResponse } from 'next/server';
import { createElement } from 'react';
import { jeigerTokens, oklchToHex } from '@jeiger/config';
import { EventInvitationStyleSchema, IdSchema, type InvitationStyleView } from '@jeiger/contracts';

import { PREVIEW_IMAGE_SIZE } from '@/lib/event-preview';
import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import { cachedPublicFlags } from '@/lib/server/cached';
import { publicEventView } from '@/lib/server/events';

const CACHE = 'public, max-age=600, s-maxage=600';

/*
 * The coverless card's colours, from the palette rather than literals
 * (ADR-012): the image renderer takes no CSS variables and no `oklch()`, so the
 * kit's own converter turns each ramp step into the hex it draws.
 */
const { palette } = jeigerTokens;
const FILL = `linear-gradient(135deg, ${oklchToHex(palette['regolith-0'])} 0%, ${oklchToHex(
  palette['regolith-100'],
)} 55%, ${oklchToHex(palette['ember-700'])} 100%)`;
const INK = oklchToHex(palette['regolith-900']);

const notFound = (): NextResponse =>
  new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ eventId: string }> },
): Promise<Response> {
  const { eventId } = await context.params;
  if (!IdSchema.safeParse(eventId).success) return notFound();

  const flags = await cachedPublicFlags();
  if (flags['event_link_previews'] !== true) return notFound();
  const forward = forwardedFrom(request);
  const event = await publicEventView(eventId, forward);
  if (event === null || event.type === 'date' || event.status !== 'published') return notFound();

  if (event.coverMediaId !== null) {
    try {
      // Anonymous, like everything else here: the API answers a stranger's picture or a 404.
      const drawn = await rawApiFetch({
        path: `/events/${encodeURIComponent(eventId)}/preview-image`,
        forward,
      });
      if (drawn.ok && drawn.headers.get('content-type')?.startsWith('image/png') === true) {
        return new NextResponse(await drawn.arrayBuffer(), {
          headers: { 'Content-Type': 'image/png', 'Cache-Control': CACHE },
        });
      }
    } catch {
      // The title card below is still a preview.
    }
  }

  // TASK-172 · `EVT-15`: a styled Meetup's card is in its own colours, the
  // text colour the style computed (AA). Read anonymously, as the rest here.
  const look = await anonymousStyle(eventId, forward);

  return new ImageResponse(
    createElement(
      'div',
      {
        style: {
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'flex-end',
          padding: 72,
          background:
            look === null
              ? FILL
              : `linear-gradient(135deg, ${look.background} 0%, ${look.background} 60%, ${look.accent} 100%)`,
          color: look === null ? INK : look.foreground,
          fontSize: 64,
          fontWeight: 700,
          lineHeight: 1.1,
        },
      },
      (event.title ?? 'JEIGER').slice(0, 120),
    ),
    { ...PREVIEW_IMAGE_SIZE, headers: { 'Cache-Control': CACHE } },
  );
}

/** The event's resolved style, as a stranger may read it; `null` for none or any refusal. */
async function anonymousStyle(
  eventId: string,
  forward: ReturnType<typeof forwardedFrom>,
): Promise<InvitationStyleView | null> {
  try {
    const response = await rawApiFetch({
      path: `/events/${encodeURIComponent(eventId)}/invitation-style`,
      forward,
    });
    if (!response.ok) return null;
    const parsed = EventInvitationStyleSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.style : null;
  } catch {
    return null;
  }
}
