/**
 * `/biz/:slug/photos` — the gallery (`MED-1`, feature map §17).
 *
 * `order=popular` is feature map §17's "popular photos", ranked by views within
 * `media.popular_window_days`. Not `position`: that is the owner's own
 * arrangement and it is what the *cover* follows, while a gallery somebody has
 * come to browse is better served by what other people actually looked at.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PhotoGallery } from '@/components/business/photo-gallery';
import { gallery } from '@/lib/server/business';
import { loadBusinessPage } from '@/lib/server/business-page';
import { toResolvedImage } from '@/lib/server/media';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [data, t] = await Promise.all([loadBusinessPage(slug), getTranslations('business')]);

  return { title: `${t('tabs.photos')} · ${data.business.name}` };
}

/** `GALLERY_MAX_PAGE_SIZE` on the API is the ceiling; this is one screenful. */
const PAGE_SIZE = 60;

export default async function BusinessPhotosPage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const { slug } = await params;
  const [data, t] = await Promise.all([loadBusinessPage(slug), getTranslations('business.photos')]);

  /*
   * One request, not one per photo.
   *
   * The gallery answers with whole `MediaView`s — every variant and its URL —
   * so there is nothing left to fetch. `toResolvedImage` is the same reader
   * `cachedImage` uses, applied to rows already in hand.
   */
  const media = await gallery('business', data.business.id, {
    order: 'popular',
    limit: PAGE_SIZE,
  });

  const photos = media
    .map((item) => {
      const image = toResolvedImage(item);
      return image === undefined
        ? undefined
        : {
            id: item.id,
            url: image.url,
            srcSet: image.srcSet,
            width: image.width,
            height: image.height,
            caption: item.caption,
          };
    })
    .filter((photo): photo is NonNullable<typeof photo> => photo !== undefined);

  if (photos.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('none')}</p>;
  }

  return <PhotoGallery photos={photos} headingLevel={2} />;
}
