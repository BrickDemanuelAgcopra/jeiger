/**
 * A shared event link's picture (TASK-170 · `EVT-13`; PRD §12 q1267).
 *
 * Over the real `EventPreviewImageService` and real `sharp`, with fakes for
 * access, flags, config and the two media ports. Nothing is drawn unless every
 * gate a stranger would meet is open: the flag, an event visible to nobody in
 * particular, published and not a Date Event, and a cover that is approved,
 * public and not sensitive. When they are, the answer is a real 1200×630 PNG.
 */

import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { MediaCardsPort } from '../../../src/modules/content/media/media-cards.port.js';
import type { MediaPixelsPort } from '../../../src/modules/content/media/media-pixels.port.js';
import type { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import {
  EventPreviewImageService,
  PREVIEW_HEIGHT,
  PREVIEW_WIDTH,
} from '../../../src/modules/event/preview/event-preview-image.service.js';
import type { FlagsService } from '../../../src/modules/flags/flags.service.js';

const EVENT = 'eeeeeeee-0000-4000-8000-0000000e1701';
const COVER = 'dddddddd-0000-4000-8000-0000000d1701';

interface Options {
  readonly flagOn?: boolean;
  readonly visible?: boolean;
  readonly event?: Partial<{ status: string; type: string; coverMediaId: string | null }>;
  readonly approved?: boolean;
  readonly sensitive?: boolean;
  readonly publicUrl?: boolean;
  readonly bytes?: boolean;
}

async function build(options: Options = {}) {
  const source = await sharp({
    create: { width: 800, height: 800, channels: 3, background: { r: 200, g: 60, b: 20 } },
  })
    .webp()
    .toBuffer();
  const access = {
    loadVisible: vi.fn(async (viewer: string | null) => {
      expect(viewer).toBeNull();
      if (options.visible === false) throw new EventRejectedError('not_found', 'No such event.');
      return {
        id: EVENT,
        status: 'published',
        type: 'meetup',
        coverMediaId: COVER,
        ...options.event,
      };
    }),
  } as unknown as EventAccess;
  const flags = { isOn: vi.fn(async () => options.flagOn ?? true) } as unknown as FlagsService;
  const config = { get: vi.fn(async () => 100_000_000) } as unknown as ConfigStore;
  const variant = {
    name: 'large',
    key: 'k',
    contentType: 'image/webp',
    bytes: source.length,
    width: 800,
    height: 800,
    ...(options.publicUrl === false
      ? { signedUrl: 'https://media.invalid/s?sig=1' }
      : { url: 'https://cdn.jeiger.invalid/media-public/k.webp' }),
  };
  const cards: MediaCardsPort = {
    cardsFor: vi.fn(async () =>
      options.approved === false
        ? new Map()
        : new Map([
            [
              COVER,
              {
                id: COVER,
                sensitive: options.sensitive ?? false,
                variants: { large: variant },
              } as never,
            ],
          ]),
    ),
  };
  const pixels: MediaPixelsPort = {
    bytesFor: vi.fn(async () =>
      options.bytes === false
        ? new Map()
        : new Map([
            [
              COVER,
              { mediaId: COVER, data: source, mimeType: 'image/webp', width: 800, height: 800 },
            ],
          ]),
    ),
  };
  return {
    service: new EventPreviewImageService(access, flags, config, cards, pixels),
    pixels,
  };
}

describe('EventPreviewImageService (EVT-13, q1267)', () => {
  it('draws a 1200×630 PNG from the public cover, read through MEDIA_PIXELS as the event', async () => {
    const { service, pixels } = await build();
    const png = await service.render(EVENT, 'CA');
    expect(png).toBeInstanceOf(Buffer);
    const meta = await sharp(png).metadata();
    expect(meta).toMatchObject({ format: 'png', width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT });
    expect(pixels.bytesFor).toHaveBeenCalledWith('event', EVENT, [COVER], expect.any(Object));
  });

  it.each<[string, Options]>([
    ['the flag is off', { flagOn: false }],
    ['a stranger may not see the event', { visible: false }],
    ['the event is a draft', { event: { status: 'draft' } }],
    ['the event is a Date Event', { event: { type: 'date' } }],
    ['there is no cover', { event: { coverMediaId: null } }],
    ['the cover is not approved', { approved: false }],
    ['the cover is sensitive', { sensitive: true }],
    ['the cover is only reachable by a signed URL', { publicUrl: false }],
    ['no derived variant can be read', { bytes: false }],
  ])('draws nothing when %s', async (_why, options) => {
    const { service } = await build(options);
    expect(await service.render(EVENT, 'CA')).toBeUndefined();
  });
});
