/**
 * The link-preview render cache against a real Redis (TASK-179 · `EVT-13`,
 * PRD §12 q1267; the #146 review).
 *
 * The unit spec covers the rules over a fake; this covers what a fake can only
 * imitate: the PNG round-trips through a real Redis value byte for byte, under
 * `event:preview:v1:<eventId>:<coverMediaId>` with a day's TTL, and a second
 * request — from a second service instance, as a second api-core replica would
 * be — reads it without decoding the cover. Real `sharp`; access, flags, config
 * and the media ports are fakes.
 */

import { randomUUID } from 'node:crypto';

import { Redis } from 'ioredis';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import type { MediaCardsPort } from '../../src/modules/content/media/media-cards.port.js';
import type { MediaPixelsPort } from '../../src/modules/content/media/media-pixels.port.js';
import type { EventAccess } from '../../src/modules/event/access/event-access.service.js';
import {
  PREVIEW_IMAGE_CACHE_PREFIX,
  PREVIEW_IMAGE_CACHE_SECONDS,
} from '../../src/modules/event/event.constants.js';
import {
  EventPreviewImageService,
  PREVIEW_HEIGHT,
  PREVIEW_WIDTH,
} from '../../src/modules/event/preview/event-preview-image.service.js';
import type { FlagsService } from '../../src/modules/flags/flags.service.js';

describe('the preview render cache in Redis (TASK-179, q1267)', () => {
  let redis: Redis;
  let source: Buffer;
  const eventId = randomUUID();
  const coverId = randomUUID();
  const key = `${PREVIEW_IMAGE_CACHE_PREFIX}:${eventId}:${coverId}`;

  beforeAll(async () => {
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
    source = await sharp({
      create: { width: 900, height: 600, channels: 3, background: { r: 30, g: 90, b: 160 } },
    })
      .webp()
      .toBuffer();
  });

  afterAll(async () => {
    await redis.del(key);
    redis.disconnect();
  });

  /** One api-core replica's service: its own instance, the shared Redis. */
  function replica() {
    const access = {
      loadVisible: async () => ({
        id: eventId,
        status: 'published',
        type: 'meetup',
        coverMediaId: coverId,
      }),
    } as unknown as EventAccess;
    const flags = { isOn: async () => true } as unknown as FlagsService;
    const config = { get: async () => 100_000_000 } as unknown as ConfigStore;
    const cards: MediaCardsPort = {
      cardsFor: async () =>
        new Map([
          [
            coverId,
            {
              id: coverId,
              sensitive: false,
              variants: {
                large: {
                  name: 'large',
                  key: 'k',
                  contentType: 'image/webp',
                  bytes: source.length,
                  width: 900,
                  height: 600,
                  url: 'https://cdn.jeiger.invalid/media-public/k.webp',
                },
              },
            } as never,
          ],
        ]),
    };
    const pixels: MediaPixelsPort = {
      bytesFor: vi.fn(
        async () =>
          new Map([
            [
              coverId,
              { mediaId: coverId, data: source, mimeType: 'image/webp', width: 900, height: 600 },
            ],
          ]),
      ),
    };
    return {
      service: new EventPreviewImageService(access, flags, config, redis, cards, pixels),
      pixels,
    };
  }

  it('keeps the PNG in Redis for a day, and a second replica serves it without decoding', async () => {
    await redis.del(key);
    const first = replica();
    const drawn = await first.service.render(eventId, undefined);
    expect(drawn).toBeInstanceOf(Buffer);
    expect(await sharp(drawn).metadata()).toMatchObject({
      format: 'png',
      width: PREVIEW_WIDTH,
      height: PREVIEW_HEIGHT,
    });

    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(PREVIEW_IMAGE_CACHE_SECONDS - 60);
    expect(ttl).toBeLessThanOrEqual(PREVIEW_IMAGE_CACHE_SECONDS);

    const second = replica();
    const served = await second.service.render(eventId, undefined);
    expect(second.pixels.bytesFor).not.toHaveBeenCalled();
    expect(served?.equals(drawn as Buffer)).toBe(true);
  });
});
