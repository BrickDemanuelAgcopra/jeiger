/**
 * What is saved in a collection (`COL-1`, feature map §18).
 *
 * ## A collection item is a reference, and the entities are resolved here
 *
 * `GET /collections/:id/items` answers `{ entityType, entityId, note,
 * position }` and nothing else — there is no batch read that turns a page of
 * those into businesses and products, the same gap `lib/server/media.ts`
 * records for media. So each reference is resolved concurrently and an
 * unresolvable one is rendered as such rather than dropped: a saved listing
 * that has since been unpublished should read as "no longer available" to the
 * person who saved it, not silently vanish from their own list.
 *
 * A product costs two reads — `GET /products/:id` answers the product but not
 * its shop's slug, and a link needs one — which makes this the clearest case
 * for the batch endpoint PRD §12 records.
 *
 * ## Events are not resolvable yet
 *
 * `CollectionEntityType` is `business | product | event`, and `EVT-*` is P43's.
 * An event entry renders as a reference with its note, which is what the item
 * actually is today.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { giftCheckoutPath, wishlistRowGiftable } from '@jeiger/contracts';
import { buttonVariants, cn, formatMoney } from '@jeiger/ui';

import { RemoveEntryButton } from '@/components/collections/remove-entry-button';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { business, gallery } from '@/lib/server/business';
import {
  cachedImage,
  drawableUnasked,
  toResolvedImage,
  type ResolvedImage,
} from '@/lib/server/media';
import type { ApiCollection, ApiCollectionItem } from '@/lib/server/content';
import { glassPanel } from '@/lib/glass';

export interface CollectionEntriesProps {
  readonly csrf: string;
  readonly collectionId: string;
  readonly items: readonly ApiCollectionItem[];
  /** Owner or collaborator: only they may remove an entry. */
  readonly editable: boolean;
  readonly locale: string;
  /**
   * P76 · `COL-2`: the collection's kind and the viewer's relation to it, so
   * each row asks `wishlistRowGiftable` (P94d, the rule the phone applies too)
   * whether to offer "Gift this" — addressed by the list and the item (the API
   * resolves the owner; the page never needs to know who that is). The API is
   * the check; this is the offer.
   */
  readonly list?: Pick<ApiCollection, 'kind' | 'relation'>;
}

interface ResolvedEntry {
  readonly item: ApiCollectionItem;
  readonly title: string;
  readonly subtitle?: string;
  readonly href?: string;
  readonly image?: ResolvedImage;
}

export async function CollectionEntries({
  csrf,
  collectionId,
  items,
  editable,
  locale,
  list,
}: CollectionEntriesProps): Promise<React.JSX.Element> {
  const t = await getTranslations('collections');

  if (items.length === 0) {
    return <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('empty')}</p>;
  }

  const entries = await Promise.all(
    items.map(async (item) => resolveEntry(item, locale, t('unavailable'), t('eventEntry'))),
  );

  return (
    <ul className="flex flex-col gap-3">
      {entries.map((entry) => (
        <li key={entry.item.id} className={glassPanel('flex items-center gap-3 p-3')}>
          {entry.image === undefined ? (
            <span aria-hidden="true" className="jg-placeholder size-14 shrink-0 rounded-md" />
          ) : (
            <img
              src={entry.image.url}
              srcSet={entry.image.srcSet}
              sizes="56px"
              alt=""
              width={entry.image.width}
              height={entry.image.height}
              loading="lazy"
              decoding="async"
              className="size-14 shrink-0 rounded-md object-cover"
            />
          )}

          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-medium">
              {entry.href === undefined ? (
                entry.title
              ) : (
                <Link href={entry.href} className="underline-offset-4 hover:underline">
                  {entry.title}
                </Link>
              )}
            </h3>
            {entry.subtitle === undefined ? null : (
              <p className="truncate text-sm text-foreground-muted">{entry.subtitle}</p>
            )}
            {/* TASK-294: the combination wished for ("Navy / M"). */}
            {entry.item.variantLabel == null ? null : (
              <p className="truncate text-sm text-foreground-muted" data-slot="wishlist-variant">
                {entry.item.variantLabel}
              </p>
            )}
            {entry.item.note === null ? null : (
              <p className="mt-1 text-sm text-foreground-muted italic">{entry.item.note}</p>
            )}
          </div>

          {list !== undefined &&
          wishlistRowGiftable(list, entry.item) &&
          entry.href !== undefined ? (
            <Link
              href={giftCheckoutPath(
                entry.item.entityId,
                { collectionId, itemId: entry.item.id },
                entry.item.variantId ?? null,
              )}
              className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'shrink-0')}
              aria-label={t('giftThis', { name: entry.title })}
              data-testid="wishlist-gift"
            >
              {t('gift')}
            </Link>
          ) : null}

          {editable ? (
            <RemoveEntryButton
              csrf={csrf}
              collectionId={collectionId}
              itemId={entry.item.id}
              label={t('remove', { name: entry.title })}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * One reference → something renderable.
 *
 * Every failure resolves to a titled placeholder rather than throwing: one
 * unpublished listing must not take out the whole collection page.
 */
async function resolveEntry(
  item: ApiCollectionItem,
  locale: string,
  unavailableLabel: string,
  eventLabel: string,
): Promise<ResolvedEntry> {
  try {
    if (item.entityType === 'business') return await resolveBusiness(item, unavailableLabel);
    if (item.entityType === 'product') return await resolveProduct(item, locale);
    // `event` — P43's.
    return { item, title: eventLabel };
  } catch {
    return { item, title: unavailableLabel };
  }
}

async function resolveBusiness(
  item: ApiCollectionItem,
  unavailableLabel: string,
): Promise<ResolvedEntry> {
  const listing = await business(item.entityId);
  if (listing === null) return { item, title: unavailableLabel };

  const photos = await gallery('business', listing.id, { order: 'position', limit: 1 });
  // The gallery carries its variants; a second read would be the same bytes.
  // A saved-item thumbnail is a tile in a grid of tiles (q633).
  const image = drawableUnasked(photos[0] === undefined ? undefined : toResolvedImage(photos[0]));
  const city = listing.address?.city;

  return {
    item,
    title: listing.name,
    ...(city === null || city === undefined ? {} : { subtitle: city }),
    href: `/biz/${listing.slug}`,
    ...(image === undefined ? {} : { image }),
  };
}

interface ProductPayload {
  readonly businessId: string;
  readonly name: string;
  readonly slug: string;
  readonly priceMinor: number | null;
  readonly currency: string;
  readonly images: readonly string[];
}

async function resolveProduct(item: ApiCollectionItem, locale: string): Promise<ResolvedEntry> {
  const product = await apiFetch<ProductPayload>({
    path: `/products/${item.entityId}`,
    forward: await forwardedFromHeaders(),
  });
  const [listing, image] = await Promise.all([
    business(product.businessId),
    product.images[0] === undefined
      ? undefined
      : cachedImage(product.images[0]).then(drawableUnasked),
  ]);

  if (listing === null) return { item, title: product.name };

  const price =
    product.priceMinor === null
      ? undefined
      : formatMoney(product.priceMinor, product.currency, locale);

  return {
    item,
    title: product.name,
    subtitle: price === undefined ? listing.name : `${listing.name} · ${price}`,
    href: `/biz/${listing.slug}/products#${product.slug}`,
    ...(image === undefined ? {} : { image }),
  };
}
