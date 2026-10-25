/**
 * What a shared `/events/:id` link unfurls into (TASK-170 · `EVT-13`; PRD §12
 * q1267). Pure, so the unit test can hold every rule without a server.
 *
 * - **Only what a signed-out visitor may already see.** The caller passes the
 *   event's *public* view (read with no session); an event that is not public
 *   has no preview at all, and the site's default card is what a crawler gets.
 * - **`og:url` is the canonical `/events/:id`**, and the image is
 *   `/api/events/:id/preview-image` — neither can carry a query, so nothing a
 *   visitor arrived with (an invitation token on `/i/*`, a `?t=` anywhere)
 *   reaches a preview. `/i/*` itself declares no preview.
 * - **Text, never markup.** The description is the event's rich text reduced
 *   to plain words and cut on a word boundary; React escapes the attribute.
 */

import type { Metadata } from 'next';

/** The preview image's size: the Open Graph and `summary_large_image` shape. */
export const PREVIEW_IMAGE_SIZE = { width: 1200, height: 630 } as const;

/** The longest description a preview carries. */
export const PREVIEW_DESCRIPTION_MAX = 200;

export interface PreviewEvent {
  readonly id: string;
  readonly title: string | null;
  readonly description: string | null;
}

export const eventPreviewPath = (eventId: string): string =>
  `/events/${encodeURIComponent(eventId)}`;

export const eventPreviewImagePath = (eventId: string): string =>
  `/api/events/${encodeURIComponent(eventId)}/preview-image`;

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
};

/** Rich text as one line of plain words, at most `max` characters. */
export function previewDescription(
  html: string | null,
  max: number = PREVIEW_DESCRIPTION_MAX,
): string | undefined {
  if (html === null) return undefined;
  const text = html
    .replaceAll(/<[^>]*>/gu, ' ')
    .replaceAll(/&(#39|[a-z]+);/giu, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole)
    .replaceAll(/\s+/gu, ' ')
    .trim();
  if (text.length === 0) return undefined;
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * The `openGraph` and `twitter` fields for one public event. `absolute` turns
 * a path into this site's URL (`lib/server/site.ts`), passed in so this stays
 * pure.
 */
export function eventPreviewMetadata(
  event: PreviewEvent,
  fallbackTitle: string,
  absolute: (path: string) => string,
): Pick<Metadata, 'openGraph' | 'twitter' | 'alternates'> {
  const title = event.title ?? fallbackTitle;
  const description = previewDescription(event.description);
  const url = absolute(eventPreviewPath(event.id));
  const image = {
    url: absolute(eventPreviewImagePath(event.id)),
    width: PREVIEW_IMAGE_SIZE.width,
    height: PREVIEW_IMAGE_SIZE.height,
    alt: title,
  };
  return {
    alternates: { canonical: url },
    openGraph: {
      type: 'website',
      url,
      title,
      ...(description === undefined ? {} : { description }),
      images: [image],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      ...(description === undefined ? {} : { description }),
      images: [image.url],
    },
  };
}
