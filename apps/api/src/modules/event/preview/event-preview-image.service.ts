/**
 * The picture a shared `/events/:id` link unfurls with (TASK-170 · `EVT-13`;
 * PRD §12 q1267, PDD §8.13): the event's cover blurred to fill 1200×630, the
 * whole cover on top.
 *
 * In the API rather than the web for two facts the first draft met: the cover's
 * variants are WebP (`media.image_formats`), which the web's image renderer
 * cannot decode, and `sharp` is proven in this deployable's image (the MED-*
 * pipeline) and not in the web's. So the bytes never cross the network at all:
 * `MEDIA_PIXELS` reads a derived variant from storage (never the original,
 * which may still carry EXIF), owner-checked against the event.
 *
 * Everything drawn is what a **signed-out** visitor may already see, or the
 * answer is `undefined` (a 404, and the web draws a title card instead):
 *
 * - `event_link_previews` on, for an anonymous context;
 * - the event visible to nobody in particular (`EventAccess.canView(null)`),
 *   published, and not a Date Event;
 * - a cover `MEDIA_CARDS` answers — approved — that is **public** (a variant
 *   with a CDN `url`, never only a signed one) and not sensitive.
 *
 * ## The render is cached (TASK-179)
 *
 * The route is `@Public()`, and a render decodes a cover of up to 15 MB twice.
 * So the PNG is kept in Redis under the event **and its cover's id**
 * (`event:preview:v1:<eventId>:<coverMediaId>`, a day): a new cover is a new
 * key, which is the invalidation, and the old key expires on its own. Every
 * gate above is still asked on every request, before the cache — a cached
 * picture is never served for an event or a cover that has stopped being
 * public. Concurrent misses for one key in one process share one render. A
 * Redis error is a miss, never a refusal: the picture is drawn and not kept.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import sharp from 'sharp';
import type { MediaView } from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  MEDIA_CARDS,
  drawableUnasked,
  type MediaCardsPort,
} from '../../content/media/media-cards.port.js';
import { MEDIA_PIXELS, type MediaPixelsPort } from '../../content/media/media-pixels.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { EventAccess } from '../access/event-access.service.js';
import { EventRejectedError } from '../event-errors.js';
import { PREVIEW_IMAGE_CACHE_PREFIX, PREVIEW_IMAGE_CACHE_SECONDS } from '../event.constants.js';

/** The Open Graph / `summary_large_image` frame. */
export const PREVIEW_WIDTH = 1200;
export const PREVIEW_HEIGHT = 630;

/** The most bytes a cover variant may be to be drawn. */
export const PREVIEW_SOURCE_MAX_BYTES = 15 * 1024 * 1024;

@Injectable()
export class EventPreviewImageService {
  private readonly logger = new Logger(EventPreviewImageService.name);
  /** Renders in flight in this process, by cache key. */
  private readonly drawing = new Map<string, Promise<Buffer | undefined>>();

  constructor(
    private readonly access: EventAccess,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    @InjectRedis('cache') private readonly redis: RedisKeyValue,
    @Optional() @Inject(MEDIA_CARDS) private readonly cards?: MediaCardsPort,
    @Optional() @Inject(MEDIA_PIXELS) private readonly pixels?: MediaPixelsPort,
  ) {}

  /** A PNG, or `undefined` when there is nothing a stranger may be shown. */
  async render(eventId: string, country: string | undefined): Promise<Buffer | undefined> {
    if (this.cards === undefined || this.pixels === undefined) return undefined;
    const flagContext = country === undefined ? {} : { country };
    if (!(await this.flags.isOn('event_link_previews', flagContext))) return undefined;

    let coverMediaId: string;
    try {
      const event = await this.access.loadVisible(null, eventId);
      if (event.status !== 'published' || event.type === 'date') return undefined;
      if (event.coverMediaId === null) return undefined;
      coverMediaId = event.coverMediaId;
    } catch (error) {
      if (error instanceof EventRejectedError) return undefined;
      throw error;
    }

    const view = drawableUnasked((await this.cards.cardsFor([coverMediaId])).get(coverMediaId));
    if (view === undefined || !isPublic(view)) return undefined;

    const key = `${PREVIEW_IMAGE_CACHE_PREFIX}:${eventId}:${coverMediaId}`;
    const cached = await this.cached(key);
    if (cached !== undefined) return cached;

    const inFlight = this.drawing.get(key);
    if (inFlight !== undefined) return inFlight;
    const drawn = this.draw(eventId, coverMediaId).finally(() => this.drawing.delete(key));
    this.drawing.set(key, drawn);
    const png = await drawn;
    if (png !== undefined) await this.keep(key, png);
    return png;
  }

  private async cached(key: string): Promise<Buffer | undefined> {
    try {
      const value = await this.redis.get(key);
      return value === null ? undefined : Buffer.from(value, 'base64');
    } catch (error) {
      this.logger.warn(`preview cache read failed; drawing: ${messageOf(error)}`);
      return undefined;
    }
  }

  private async keep(key: string, png: Buffer): Promise<void> {
    try {
      await this.redis.set(key, png.toString('base64'), 'EX', PREVIEW_IMAGE_CACHE_SECONDS);
    } catch (error) {
      this.logger.warn(`preview cache write failed: ${messageOf(error)}`);
    }
  }

  private async draw(eventId: string, coverMediaId: string): Promise<Buffer | undefined> {
    if (this.pixels === undefined) return undefined;
    const found = await this.pixels.bytesFor('event', eventId, [coverMediaId], {
      maxWidth: PREVIEW_WIDTH,
      maxBytes: PREVIEW_SOURCE_MAX_BYTES,
    });
    const source = found.get(coverMediaId);
    if (source === undefined) return undefined;

    try {
      const maxPixels = await this.config.get('upload.max_image_pixels');
      const decode = () => sharp(source.data, { limitInputPixels: maxPixels, pages: 1 });
      const fill = await decode()
        .resize(PREVIEW_WIDTH, PREVIEW_HEIGHT, { fit: 'cover' })
        .blur(40)
        .modulate({ brightness: 0.7 })
        .toBuffer();
      const whole = await decode()
        .resize(PREVIEW_WIDTH, PREVIEW_HEIGHT, { fit: 'inside' })
        .toBuffer({ resolveWithObject: true });
      return await sharp(fill)
        .composite([
          {
            input: whole.data,
            left: Math.round((PREVIEW_WIDTH - whole.info.width) / 2),
            top: Math.round((PREVIEW_HEIGHT - whole.info.height) / 2),
          },
        ])
        .png()
        .toBuffer();
    } catch (error) {
      this.logger.warn(`the preview of ${eventId} could not be drawn: ${messageOf(error)}`);
      return undefined;
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A cover a crawler may fetch: at least one variant on the public CDN (`url`, not `signedUrl`). */
function isPublic(view: MediaView): boolean {
  return Object.values(view.variants).some(
    (variant) => variant !== undefined && 'url' in variant && typeof variant.url === 'string',
  );
}
