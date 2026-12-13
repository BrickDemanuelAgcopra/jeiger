/**
 * One product (`BIZ-3`, `HOME-6`).
 *
 * The content editor, the status and featured controls, the archive button, and
 * `HOME-6`'s card-action counters — which is the honest version of "how is this
 * product doing" that Phase 1 can answer. The charts are `TASK-089b`'s (P89a built the read model).
 *
 * ## A moderation note is shown when there is one
 *
 * A product an operator rejected carries the reason, and a screen that showed
 * only the status would leave somebody guessing what to change.
 */

import type { Metadata } from 'next';
import { permitToday, type MediaView } from '@jeiger/contracts';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button, glassFrames } from '@jeiger/ui';

import { glassAs } from '@/components/glass';
import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import {
  ProductFeatureControl,
  ProductStatusControls,
} from '@/components/products/product-controls';
import { ProductEditor } from '@/components/products/product-editor';
import { ProductPhotos, type ProductPhoto } from '@/components/products/product-photos';
import { ProductPermitsSection } from '@/components/permits/permit-forms';
import { archiveProductAction } from '@/actions/product.actions';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { productGallery, thumbnailUrl } from '@/lib/server/media';
import { membership } from '@/lib/server/memberships';
import { productPermitState } from '@/lib/server/permits';
import { product, productStats, productTypes } from '@/lib/server/products';
import { productCategories } from '@/lib/server/taxonomy';

const MANAGE = 'permission.product.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('products');
  return { title: t('title') };
}

export default async function ProductPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; productId: string }>;
  readonly searchParams: Promise<{ photos?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const { businessId, productId } = await params;
  // Set by the create screen when a photo chosen there did not upload (TASK-276).
  const photosFailed = (await searchParams).photos === 'failed';
  const [mine, t, tApp, tPermits] = await Promise.all([
    membership(businessId),
    getTranslations('products'),
    getTranslations('app'),
    getTranslations('permits'),
  ]);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [row, stats, categories, gallery, types, permits] = await Promise.all([
    product(businessId, productId),
    productStats(businessId, productId),
    productCategories(),
    productGallery(productId),
    productTypes(),
    // TASK-295: the permits the product's type lists and what blocks publishing.
    productPermitState(businessId, productId),
  ]);

  if (!row.ok) {
    // A product id that is not this listing's answers 404 at the API, and this
    // is the same answer — so the URL cannot be used to probe another
    // business's catalogue.
    if (row.reason === 'not_found') notFound();
    return (
      <Panel title={t('title')}>
        <ReadNotice reason={row.reason} />
      </Panel>
    );
  }

  return (
    <>
      <PageHeader title={row.data.name} description={t('subtitle')} />

      {row.data.moderationNote === null ? null : (
        <output className={glassAs(glassFrames.strip, 'block px-4 py-3 text-sm')}>
          {row.data.moderationNote}
        </output>
      )}

      <Panel title={t('status')}>
        <div className="space-y-3">
          <ProductStatusControls
            businessId={businessId}
            product={row.data}
            csrfField={<CsrfField />}
          />
          <ProductFeatureControl
            businessId={businessId}
            product={row.data}
            csrfField={<CsrfField />}
            upgradeHref={businessPath(businessId, 'billing')}
          />
          <form action={archiveProductAction}>
            <CsrfField />
            <input type="hidden" name="businessId" value={businessId} />
            <input type="hidden" name="productId" value={productId} />
            <Button type="submit" size="sm" variant="ghost">
              {t('archive')}
            </Button>
          </form>
        </div>
      </Panel>

      <Panel title={t('images')}>
        {photosFailed ? (
          <p role="alert" className="mb-3 text-sm text-danger" data-testid="photos-failed">
            {t('stagedPhotosFailed')}
          </p>
        ) : null}
        <ProductPhotos
          businessId={businessId}
          productId={productId}
          photos={photosOf(row.data.images, gallery.ok ? gallery.data : [])}
          csrfField={<CsrfField />}
        />
      </Panel>

      <Panel title={t('title')}>
        {categories.ok ? (
          <ProductEditor
            businessId={businessId}
            product={row.data}
            categories={categories.data}
            {...(types.ok ? { productTypes: types.data } : {})}
            variantPhotos={photosOf(row.data.images, gallery.ok ? gallery.data : [])}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={categories.reason} />
        )}
      </Panel>

      {/* TASK-295 · `BIZ-12` D: the permit refusal on Publish points here. */}
      <section id="permits" aria-label={tPermits('section')}>
        <Panel title={tPermits('section')}>
          {permits.ok ? (
            <ProductPermitsSection
              businessId={businessId}
              productId={productId}
              state={permits.data}
              today={permitToday(new Date())}
              sellerPermitsHref={businessPath(businessId, 'permits')}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={permits.reason} />
          )}
        </Panel>
      </section>

      <Panel title={t('stats')}>
        {stats.ok ? (
          <dl className="grid gap-3 sm:grid-cols-4">
            {(
              [
                ['visits', stats.data.visits],
                ['likes', stats.data.likes],
                ['wishlists', stats.data.wishlists],
                ['shares', stats.data.shares],
              ] as const
            ).map(([key, value]) => (
              <div key={key}>
                <dt className="text-sm text-foreground-muted">{key}</dt>
                <dd className="type-h4">{value}</dd>
              </div>
            ))}
          </dl>
        ) : stats.reason === 'not_found' ? (
          // No row yet: the nightly aggregation has not run for a product
          // nobody has seen. Zero is the truth and an error is not.
          <p className="text-sm text-foreground-muted">{tApp('none')}</p>
        ) : (
          <ReadNotice reason={stats.reason} />
        )}
      </Panel>
    </>
  );
}

/**
 * The product's photos in its own order, each with a thumbnail from its
 * gallery (TASK-272). An id the gallery did not answer (still processing, or
 * the read failed) is kept with no thumbnail rather than dropped, so the next
 * save does not quietly remove it.
 */
function photosOf(
  images: readonly string[],
  gallery: readonly MediaView[],
): readonly ProductPhoto[] {
  const byId = new Map(gallery.map((item) => [item.id, item]));
  return images.map((id) => {
    const item = byId.get(id);
    const thumbnail = item === undefined ? undefined : thumbnailUrl(item);
    return {
      id,
      ...(thumbnail === undefined ? {} : { thumbnail }),
      pending: item?.status === 'pending',
    };
  });
}
