/**
 * The home page's CMS bands (P90 · `CMS-1`; feature map §6 "CMS hero &
 * sections", §35 row 1) — the provider `FeedSectionRegistry` has waited for
 * since P23.
 *
 * A band is on a reader's home page when it is **published**, its schedule
 * covers now (a seasonal band has a window), and its region is `global` or the
 * reader's. The registry tells a provider the region and the language and
 * nothing about the viewer (ADR-030 §9), so a band has no visibility rule —
 * that is what keeps the home page cacheable.
 *
 * Images are turned into URLs through `MEDIA_CARDS`, the port the masonry's
 * own cards use: approved items only, and the public/private decision is the
 * media module's, never re-derived here. A band or item whose image is not
 * (or no longer) approved is drawn without one.
 *
 * A failure here is an empty home page band, never a failed feed — the
 * registry catches and logs, and this provider adds nothing that could throw
 * past it.
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  cmsScheduledNow,
  type CmsHomeSectionBody,
  type FeedSection,
  type MediaView,
} from '@jeiger/contracts';

import {
  drawableUnasked,
  MEDIA_CARDS,
  type MediaCardsPort,
} from '../content/media/media-cards.port.js';
import {
  FeedSectionRegistry,
  type FeedSectionContext,
  type FeedSectionProvider,
} from '../feed/feed-section.registry.js';
import { CmsReadService, localized } from './cms-read.service.js';
import { CmsStore } from './cms.store.js';

/** Largest first: a band is a wide picture. */
const IMAGE_PREFERENCE = ['large', 'medium', 'small', 'thumb'] as const;

/**
 * A band's or an item's picture, or `null`. A sensitive one is dropped and the
 * band drawn without it: a home-feed band has no room for a cover (q633).
 */
export function imageUrlOf(media: MediaView | undefined): string | null {
  const drawable = drawableUnasked(media);
  if (drawable === undefined) return null;
  for (const name of IMAGE_PREFERENCE) {
    const url = drawable.variants[name]?.url;
    if (url !== undefined) return url;
  }
  return null;
}

@Injectable()
export class CmsFeedSectionsProvider implements FeedSectionProvider, OnModuleInit {
  readonly name = 'cms';

  constructor(
    private readonly registry: FeedSectionRegistry,
    private readonly store: CmsStore,
    private readonly read: CmsReadService,
    @Inject(MEDIA_CARDS) private readonly media: MediaCardsPort,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async sectionsFor(context: FeedSectionContext, now: Date = new Date()): Promise<FeedSection[]> {
    const rows = await this.store.live('home_section');
    const live = rows.filter((row) => {
      const body = row.publishedJson as CmsHomeSectionBody;
      return (
        (body.region === 'global' || body.region === context.region) && cmsScheduledNow(body, now)
      );
    });
    if (live.length === 0) return [];

    const country = context.region === 'global' ? undefined : context.region;
    const fallbacks = await this.read.fallbacks({ country });
    const mediaIds = [
      ...new Set(
        live.flatMap((row) => {
          const body = row.publishedJson as CmsHomeSectionBody;
          return [body.mediaId, ...body.items.map((item) => item.mediaId)].filter(
            (id): id is string => id !== null,
          );
        }),
      ),
    ];
    const images = mediaIds.length === 0 ? new Map() : await this.media.cardsFor(mediaIds);
    const imageOf = (id: string | null) => (id === null ? null : imageUrlOf(images.get(id)));

    return live.flatMap((row) => {
      const body = row.publishedJson as CmsHomeSectionBody;
      const heading = localized(body.locales, context.locale, fallbacks);
      if (heading === null) return [];
      return [
        {
          key: row.key,
          kind: body.kind,
          title: heading.value.title,
          subtitle: heading.value.subtitle,
          imageUrl: imageOf(body.mediaId),
          href: body.href,
          afterPosition: body.afterPosition,
          items: body.items.flatMap((item) => {
            const text = localized(item.locales, context.locale, fallbacks);
            if (text === null) return [];
            return [
              {
                title: text.value.title,
                subtitle: text.value.subtitle,
                imageUrl: imageOf(item.mediaId),
                href: item.href,
              },
            ];
          }),
        },
      ];
    });
  }
}
