/**
 * The listing's own presentation: its logo, its custom call to action and its
 * photo slideshow (P82 · `PAGE-1`; feature map §25 row 1, §9 "logo (upgrade)").
 *
 * **Every id it accepts must already be a photo of this listing.** A logo or a
 * slideshow is `media` ids on the listing row, and an id from somebody else's
 * gallery would render their photograph on this page. The check is
 * `MEDIA_LOOKUP` — the port `modules/content` exports for exactly this — and a
 * failed lookup is a refusal, because "I could not tell whose photo that is"
 * has to mean no.
 *
 * **The CTA's action is validated, its availability is not.** A custom CTA
 * naming an action this listing cannot offer today (no phone number yet, a
 * reservations attribute not yet catalogued) is **accepted**: the listing may
 * gain the number tomorrow, and `resolveCustomCta` hides the button until it
 * does. What is refused is an action outside `CUSTOM_CTA_ACTIONS` — the page's
 * own chrome — which no future state of the listing would make sensible.
 */

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  BRANDING_SLIDESHOW_MAX_VIDEOS,
  customCtaViolations,
  type CustomCta,
} from '@jeiger/contracts';

import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessStore } from '../business.store.js';

/** What a write proposes. An absent field is left alone; `null` clears it. */
export interface BrandingWrite {
  readonly logoMediaId?: string | null;
  readonly cta?: CustomCta | null;
  readonly slideshowMediaIds?: readonly string[];
}

export interface BrandingView {
  readonly logoMediaId: string | null;
  readonly cta: CustomCta | null;
  readonly slideshowMediaIds: readonly string[];
}

@Injectable()
export class PageBrandingService {
  constructor(
    private readonly businesses: BusinessStore,
    private readonly events: BusinessEvents,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
  ) {}

  async set(businessId: string, write: BrandingWrite, actorId: string): Promise<BrandingView> {
    const row = await this.businesses.findById(businessId);
    if (row === undefined) throw new NotFoundException('No such business.');

    await this.assertOwnMedia(
      businessId,
      write.logoMediaId == null ? [] : [write.logoMediaId],
      write.slideshowMediaIds ?? [],
    );

    if (write.cta != null) {
      const errors = customCtaViolations(write.cta);
      if (errors.length > 0) {
        throw new BadRequestException({
          message: 'That call to action cannot be used.',
          fieldErrors: errors,
        });
      }
    }

    await this.businesses.update(businessId, {
      ...(write.logoMediaId === undefined ? {} : { logoMediaId: write.logoMediaId }),
      ...(write.cta === undefined ? {} : { cta: write.cta }),
      ...(write.slideshowMediaIds === undefined
        ? {}
        : { slideshowMediaIds: [...write.slideshowMediaIds] }),
    });
    // The index carries the logo on a result card, so the CDC consumers have to
    // hear about it — the reason every other listing write announces.
    await this.events.updated({ businessId, change: 'branding', actorId });

    return this.read(businessId);
  }

  /** Never gated by a plan — a lapsed listing must be able to take its branding down. */
  async clear(businessId: string, actorId: string): Promise<void> {
    await this.businesses.update(businessId, {
      logoMediaId: null,
      cta: null,
      slideshowMediaIds: [],
    });
    await this.events.updated({ businessId, change: 'branding', actorId });
  }

  async read(businessId: string): Promise<BrandingView> {
    const row = await this.businesses.findById(businessId);
    if (row === undefined) throw new NotFoundException('No such business.');
    return {
      logoMediaId: row.logoMediaId,
      cta: row.cta,
      slideshowMediaIds: row.slideshowMediaIds,
    };
  }

  /**
   * Refuses an id that is not this listing's own, and a second video.
   *
   * One lookup for the whole set — `mediaIdsFor` answers with everything the
   * listing owns — rather than one round trip per photo, because a slideshow is
   * thirty ids and the answer is the same shape either way. Ownership, not
   * visibility: a photo still in moderation is the listing's own, and the
   * gallery decides separately what a viewer sees.
   *
   * TASK-325 · `PAGE-2`: the slideshow may carry **one video** of the
   * listing's own. The logo stays a picture. The videos are only read when an
   * id is not one of the listing's pictures, so a slideshow of photographs
   * costs what it did. A video still being transcoded or moderated may be
   * chosen — it is the listing's — and is simply not drawn until the media
   * pipeline has approved it, which is the reader's rule, not this one's.
   */
  private async assertOwnMedia(
    businessId: string,
    logoIds: readonly string[],
    slideshowIds: readonly string[],
  ): Promise<void> {
    if (logoIds.length === 0 && slideshowIds.length === 0) return;
    const images = new Set(await this.media.mediaIdsFor('business', businessId, 'image'));
    const notImages = slideshowIds.filter((id) => !images.has(id));
    const videos =
      notImages.length === 0
        ? new Set<string>()
        : new Set(await this.media.mediaIdsFor('business', businessId, 'video'));

    const wrong = [
      ...logoIds.filter((id) => !images.has(id)),
      ...notImages.filter((id) => !videos.has(id)),
    ];
    if (wrong.length > 0) {
      throw new BadRequestException({
        message: 'Those photos do not belong to this listing.',
        fieldErrors: [
          {
            path: 'mediaIds',
            code: 'media_not_owned',
            message: 'Every photo has to be one of this listing’s own.',
          },
        ],
      });
    }
    if (new Set(notImages).size > BRANDING_SLIDESHOW_MAX_VIDEOS) {
      throw new BadRequestException({
        message: 'A slideshow takes one video.',
        fieldErrors: [
          {
            path: 'mediaIds',
            code: 'too_many_videos',
            message: 'Choose one video for the slideshow.',
          },
        ],
      });
    }
  }
}
