/**
 * A shared `/events/:id` link's preview (TASK-170 · `EVT-13`; PRD §12 q1267).
 *
 * - The metadata is built from the event's public view and names only the
 *   canonical page and the preview-image route — no query, so nothing a
 *   visitor arrived with (an invitation token) can reach a preview.
 * - The description is plain words, cut on a word boundary.
 * - The mailed-link page `/i/:eventId` declares no preview at all.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  PREVIEW_DESCRIPTION_MAX,
  PREVIEW_IMAGE_SIZE,
  eventPreviewMetadata,
  previewDescription,
} from '@/lib/event-preview';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const SITE = 'https://jeiger.com';
const absolute = (path: string): string => `${SITE}${path}`;

describe('eventPreviewMetadata', () => {
  const metadata = eventPreviewMetadata(
    {
      id: EVENT,
      title: 'Picnic in the park',
      description: '<p>Bring <b>a</b> blanket &amp; snacks.</p>',
    },
    'Untitled event',
    absolute,
  );

  it('is a large-image card for the canonical page', () => {
    expect(metadata.alternates).toEqual({ canonical: `${SITE}/events/${EVENT}` });
    expect(metadata.openGraph).toMatchObject({
      type: 'website',
      url: `${SITE}/events/${EVENT}`,
      title: 'Picnic in the park',
      description: 'Bring a blanket & snacks.',
      images: [
        {
          url: `${SITE}/api/events/${EVENT}/preview-image`,
          width: PREVIEW_IMAGE_SIZE.width,
          height: PREVIEW_IMAGE_SIZE.height,
        },
      ],
    });
    expect(metadata.twitter).toMatchObject({
      card: 'summary_large_image',
      images: [`${SITE}/api/events/${EVENT}/preview-image`],
    });
  });

  it('never carries a query string, a token or an invitation path', () => {
    const text = JSON.stringify(metadata);
    expect(text).not.toMatch(/[?&]t=|token|\/i\//u);
    for (const url of text.match(/https?:\/\/[^"]+/gu) ?? []) expect(new URL(url).search).toBe('');
  });

  it('falls back to the untitled sentence and drops an empty description', () => {
    const bare = eventPreviewMetadata(
      { id: EVENT, title: null, description: '  <p> </p> ' },
      'Untitled event',
      absolute,
    );
    expect(bare.openGraph).toMatchObject({ title: 'Untitled event' });
    expect(bare.openGraph).not.toHaveProperty('description');
    expect(bare.twitter).not.toHaveProperty('description');
  });
});

describe('previewDescription', () => {
  it('reduces rich text to one line of words', () => {
    expect(previewDescription('<h2>Hi</h2>\n<p>See&nbsp;you&#39;re <i>there</i></p>')).toBe(
      "Hi See you're there",
    );
    expect(previewDescription(null)).toBeUndefined();
  });

  it('cuts a long description on a word boundary, with an ellipsis', () => {
    const long = Array.from({ length: 80 }, (_, index) => `word${index}`).join(' ');
    const cut = previewDescription(long) as string;
    expect(cut.length).toBeLessThanOrEqual(PREVIEW_DESCRIPTION_MAX);
    expect(cut.endsWith('…')).toBe(true);
    expect(long.startsWith(cut.slice(0, -1))).toBe(true);
    expect(cut.slice(0, -1).endsWith(' ')).toBe(false);
  });
});

describe('the bearer-link pages (`/i/:eventId`, `/pay/:chargeId`)', () => {
  it.each([
    ['/i/:eventId', async () => import('@/app/(consumer)/i/[eventId]/page')],
    ['/pay/:chargeId', async () => import('@/app/(consumer)/pay/[chargeId]/page')],
  ])(
    '%s declares no preview, so a token can never reach one',
    async (_path, load) => {
      const { generateMetadata } = await load();
      const metadata = await generateMetadata();
      expect(metadata).not.toHaveProperty('openGraph');
      expect(metadata).not.toHaveProperty('twitter');
      expect(metadata).not.toHaveProperty('alternates');
      expect(metadata).toMatchObject({ referrer: 'no-referrer', robots: { index: false } });
    },
    60_000,
  );
});
