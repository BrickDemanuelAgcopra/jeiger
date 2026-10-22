/**
 * `/biz/:slug/portfolio` — a business's past work (P82b · `PAGE-1`; feature map
 * §25 row 3's "View" column).
 *
 * Published albums only, in the order the business set, and **nothing at all**
 * when the owner's plan no longer carries `portfolio`: the API answers
 * `{ items: [] }` rather than a 403, because the albums are kept and simply not
 * rendered. The tab is not offered in that case either, so reaching this page
 * empty means the listing had a portfolio when the strip was drawn.
 *
 * ## Before and after are a pair, and the labels say which is which
 *
 * `portfolioAlbumViolations` refuses a `before` with no `after` at the write,
 * so an album that reached this page has both. The labels are rendered as text
 * beside each photo rather than encoded in the order, because a screen reader
 * user has no "left one" to compare against.
 *
 * ## Cost is a range in minor units, and it is never a quote
 *
 * Two integers and a currency. `formatMoney` from `@jeiger/ui` is the one money
 * formatter this app has; a portfolio entry says what a job like this cost, and
 * a single number would read as a price.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { formatMoney } from '@jeiger/ui';

import { loadBusinessPage } from '@/lib/server/business-page';
import { cachedImages, drawableUnaskedAll } from '@/lib/server/media';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [data, t] = await Promise.all([loadBusinessPage(slug), getTranslations('business')]);
  return { title: `${t('tabs.portfolio')} · ${data.business.name}` };
}

export default async function BusinessPortfolioPage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const { slug } = await params;
  const [data, t] = await Promise.all([
    loadBusinessPage(slug),
    getTranslations('business.portfolio'),
  ]);

  const albums = data.portfolio;

  // Every photo of every album in one pass, de-duplicated: a before/after set
  // often reuses the same shot across two albums.
  // A portfolio album is a grid of thumbnails with a caption; there is no
  // room in one for a cover's controls, so a covered photograph is not
  // drawn at all (q633).
  const images = drawableUnaskedAll(
    await cachedImages([
      ...new Set(albums.flatMap((album) => album.items.map((item) => item.mediaId))),
    ]),
  );

  return (
    <section className="flex flex-col gap-6" aria-label={t('title')}>
      {albums.length === 0 ? (
        <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('empty')}</p>
      ) : (
        albums.map((album) => (
          <article key={album.id} className={glassPanel('flex flex-col gap-3 p-4')}>
            <h2 className="type-h3">{album.title}</h2>

            {album.description === null ? null : (
              <p className="text-sm whitespace-pre-wrap">{album.description}</p>
            )}

            <p className="text-sm text-foreground-muted">
              {costOf(album, t)}
              {album.timelineDays === null
                ? null
                : `${album.costMinMinor === null && album.costMaxMinor === null ? '' : ' · '}${t(
                    'timeline',
                    { days: album.timelineDays },
                  )}`}
            </p>

            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {album.items.map((item) => {
                const image = images.get(item.mediaId);
                if (image === undefined) return null;
                return (
                  <li key={item.id} className="flex flex-col gap-1">
                    {/* eslint-disable-next-line @next/next/no-img-element -- see
                        the listing header: an unallow-listed CDN host should
                        show no photo rather than fail the whole render. */}
                    <img
                      src={image.url}
                      srcSet={image.srcSet}
                      sizes="(min-width: 640px) 240px, 45vw"
                      alt={item.caption ?? ''}
                      width={image.width}
                      height={image.height}
                      loading="lazy"
                      decoding="async"
                      className="w-full rounded-md object-cover"
                    />
                    <span className="text-xs text-foreground-subtle">{t(item.role)}</span>
                    {item.caption === null ? null : <span className="text-xs">{item.caption}</span>}
                  </li>
                );
              })}
            </ul>

            {album.cta === null ? null : <p className="text-sm font-medium">{album.cta.label}</p>}
          </article>
        ))
      )}
    </section>
  );
}

/**
 * "Cost £200 to £400", or nothing.
 *
 * A currency is required whenever either bound is set — the API refuses an
 * amount without one — so a missing currency here means the album says nothing
 * about cost at all.
 */
function costOf(
  album: {
    readonly costMinMinor: number | null;
    readonly costMaxMinor: number | null;
    readonly costCurrency: string | null;
  },
  t: (key: string, values?: Record<string, string | number>) => string,
): string | null {
  const { costMinMinor, costMaxMinor, costCurrency } = album;
  if (costCurrency === null) return null;
  if (costMinMinor === null && costMaxMinor === null) return null;

  const low = costMinMinor ?? costMaxMinor;
  const high = costMaxMinor ?? costMinMinor;
  if (low === null || high === null) return null;

  return low === high
    ? `${t('cost')} ${formatMoney(low, costCurrency)}`
    : `${t('cost')} ${t('costRange', {
        from: formatMoney(low, costCurrency),
        to: formatMoney(high, costCurrency),
      })}`;
}
