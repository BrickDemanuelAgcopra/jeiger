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
import { photoSafetyByKey } from '@/lib/server/photo-safety';
import { glassPanel } from '@/lib/glass';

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
            sensitive: image.sensitive,
            previewUrl: image.previewUrl,
          };
    })
    .filter((photo): photo is NonNullable<typeof photo> => photo !== undefined);

  if (photos.length === 0) {
    return <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('none')}</p>;
  }

  /*
   * Report, and only report (`MED-1`, feature map §17 rows 3 and 4).
   *
   * These items hang off a **business**, so there is no account to block, and
   * nothing on the wire says whether this viewer may delete one — on somebody
   * else's listing they almost never may. A control that answered 403 would be
   * worse than its absence (P54), so the gallery draws the one that works.
   */
  const safety = await photoSafetyByKey(
    photos.map((photo) => ({ key: photo.id, mediaId: photo.id, sensitive: photo.sensitive })),
  );

  return <PhotoGallery photos={photos} headingLevel={2} safety={safety} />;
}
