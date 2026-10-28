/**
 * A shared event link's picture (TASK-170 · `EVT-13`; PRD §12 q1267).
 *
 * Over the real `EventPreviewImageService` and real `sharp`, with fakes for
 * access, flags, config and the two media ports. Nothing is drawn unless every
 * gate a stranger would meet is open: the flag, an event visible to nobody in
 * particular, published and not a Date Event, and a cover that is approved,
 * public and not sensitive. When they are, the answer is a real 1200×630 PNG.
 *
 * TASK-179: the PNG is cached in Redis under the event and its cover, behind
 * every gate — a second request does not decode, a new cover draws again, a
 * gate that closes wins over the cache, and a Redis outage only costs a render.
 */

import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { MediaCardsPort } from '../../../src/modules/content/media/media-cards.port.js';
import type { MediaPixelsPort } from '../../../src/modules/content/media/media-pixels.port.js';
import type { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import {
  PREVIEW_IMAGE_CACHE_PREFIX,
  PREVIEW_IMAGE_CACHE_SECONDS,
} from '../../../src/modules/event/event.constants.js';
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

/** An in-memory `RedisKeyValue`, optionally broken. */
class FakeRedis {
  readonly values = new Map<string, string>();
  readonly ttls = new Map<string, number>();
  broken = false;

  get = vi.fn(async (key: string): Promise<string | null> => {
    if (this.broken) throw new Error('redis unavailable');
    return this.values.get(key) ?? null;
  });

  set = vi.fn(async (key: string, value: string, _ex: 'EX', seconds: number) => {
    if (this.broken) throw new Error('redis unavailable');
    this.values.set(key, value);
    this.ttls.set(key, seconds);
    return 'OK' as const;
  });

  del = vi.fn(async () => 0);
}

async function build(options: Options = {}, redis = new FakeRedis()) {
  const source = await sharp({
    create: { width: 800, height: 800, channels: 3, background: { r: 200, g: 60, b: 20 } },
  })
    .webp()
    .toBuffer();
  const state = { ...options };
  const access = {
    loadVisible: vi.fn(async (viewer: string | null) => {
      expect(viewer).toBeNull();
      if (state.visible === false) throw new EventRejectedError('not_found', 'No such event.');
      return {
        id: EVENT,
        status: 'published',
        type: 'meetup',
        coverMediaId: COVER,
        ...state.event,
      };
    }),
  } as unknown as EventAccess;
  const flags = { isOn: vi.fn(async () => state.flagOn ?? true) } as unknown as FlagsService;
  const config = { get: vi.fn(async () => 100_000_000) } as unknown as ConfigStore;
  const variant = () => ({
    name: 'large',
    key: 'k',
    contentType: 'image/webp',
    bytes: source.length,
    width: 800,
    height: 800,
    ...(state.publicUrl === false
      ? { signedUrl: 'https://media.invalid/s?sig=1' }
      : { url: 'https://cdn.jeiger.invalid/media-public/k.webp' }),
  });
  const cards: MediaCardsPort = {
    cardsFor: vi.fn(async (ids: readonly string[]) =>
      state.approved === false
        ? new Map()
        : new Map(
            ids.map((id) => [
              id,
              { id, sensitive: state.sensitive ?? false, variants: { large: variant() } } as never,
            ]),
          ),
    ),
  };
  const pixels: MediaPixelsPort = {
    bytesFor: vi.fn(async (_owner: string, _ownerId: string, ids: readonly string[]) =>
      state.bytes === false
        ? new Map()
        : new Map(
            ids.map((id) => [
              id,
              { mediaId: id, data: source, mimeType: 'image/webp', width: 800, height: 800 },
            ]),
          ),
    ),
  };
  return {
    service: new EventPreviewImageService(access, flags, config, redis, cards, pixels),
    pixels,
    redis,
    state,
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

describe('the render cache (TASK-179)', () => {
  const key = (cover = COVER) => `${PREVIEW_IMAGE_CACHE_PREFIX}:${EVENT}:${cover}`;

  it('keeps the PNG under the event and its cover for a day, and does not decode it again', async () => {
    const { service, pixels, redis } = await build();
    const first = await service.render(EVENT, 'CA');
    const second = await service.render(EVENT, 'CA');

    expect(pixels.bytesFor).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect([...redis.values.keys()]).toEqual([key()]);
    expect(redis.ttls.get(key())).toBe(PREVIEW_IMAGE_CACHE_SECONDS);
  });

  it('draws again when the cover changes, under the new cover’s key', async () => {
    const { service, pixels, redis, state } = await build();
    await service.render(EVENT, 'CA');
    const NEW_COVER = 'dddddddd-0000-4000-8000-0000000d1702';
    Object.assign(state, { event: { coverMediaId: NEW_COVER } });

    await service.render(EVENT, 'CA');
    expect(pixels.bytesFor).toHaveBeenCalledTimes(2);
    expect(pixels.bytesFor).toHaveBeenLastCalledWith(
      'event',
      EVENT,
      [NEW_COVER],
      expect.any(Object),
    );
    expect(redis.get).toHaveBeenLastCalledWith(key(NEW_COVER));
  });

  it.each<[string, Partial<Options>]>([
    ['the flag goes off', { flagOn: false }],
    ['the event stops being visible', { visible: false }],
    ['the cover is flagged sensitive', { sensitive: true }],
    ['the cover stops being public', { publicUrl: false }],
  ])('serves nothing from the cache once %s', async (_why, change) => {
    const { service, redis, state } = await build();
    expect(await service.render(EVENT, 'CA')).toBeInstanceOf(Buffer);
    expect(redis.values.size).toBe(1);

    Object.assign(state, change);
    expect(await service.render(EVENT, 'CA')).toBeUndefined();
  });

  it('shares one render between concurrent misses', async () => {
    const { service, pixels } = await build();
    const [a, b] = await Promise.all([service.render(EVENT, 'CA'), service.render(EVENT, 'CA')]);

    expect(pixels.bytesFor).toHaveBeenCalledTimes(1);
    expect(a).toBeInstanceOf(Buffer);
    expect(b).toEqual(a);
  });

  it('draws without the cache when Redis is down, rather than refusing', async () => {
    const redis = new FakeRedis();
    redis.broken = true;
    const { service, pixels } = await build({}, redis);

    expect(await service.render(EVENT, 'CA')).toBeInstanceOf(Buffer);
    expect(await service.render(EVENT, 'CA')).toBeInstanceOf(Buffer);
    expect(pixels.bytesFor).toHaveBeenCalledTimes(2);
  });

  it('keeps nothing when there is nothing to draw', async () => {
    const { service, redis } = await build({ bytes: false });

    expect(await service.render(EVENT, 'CA')).toBeUndefined();
    expect(redis.set).not.toHaveBeenCalled();
  });
});
