/**
 * The `BIZ-1` listing editor — feature map §7's first four rows plus the
 * service area and the §8 change requests.
 *
 * ## Read and write are the same permission here
 *
 * `permission.business.edit` gates both, and there is no read-only variant,
 * because the API's `GET /businesses/:id` on this path carries the same
 * permission. A member who can see the editor can use it; the `readOnly` prop
 * the components take exists for the one case the layout cannot rule out — a
 * grant revoked between the render and the click — and for the future where a
 * read-only business permission exists.
 *
 * ## Everything is a panel with its own save
 *
 * See `ListingEditor`. Four independent forms plus three more here, so a typo
 * in the phone number is one small `PATCH` rather than a write carrying forty
 * fields over a colleague's edit.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { CUSTOM_CTA_ACTIONS } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice, EmptyNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { BrandingForm } from '@/components/page/branding-form';
import { ChangeRequestForm } from '@/components/listing/change-request-form';
import { ListingEditor } from '@/components/listing/listing-editor';
import { ServiceAreaForm } from '@/components/listing/service-area-form';
import { AttributeForms, CategoryForm, HighlightsForm } from '@/components/listing/taxonomy-forms';
import { can } from '@/lib/membership';
import {
  businessDetail,
  competitorAdsRemoved,
  highlightOptions,
  serviceArea,
} from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';
import { gallery, imagesOf, toPhotoOptions, videosOf } from '@/lib/server/media';
import { slideshowVideoOf } from '@/lib/business-page-form';
import { attributeTree, businessCategories, categoryLimit } from '@/lib/server/taxonomy';

const EDIT = 'permission.business.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('listing');
  return { title: t('title') };
}

export default async function ListingPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t, tu, tc] = await Promise.all([
    membership(businessId),
    getTranslations('listing'),
    getTranslations('pageUpgrades'),
    getTranslations('pageUpgrades.ctaOptions'),
  ]);
  if (mine === undefined) notFound();
  if (!can(mine, EDIT)) return <PermissionRequired permission={EDIT} />;

  const [detail, area, categories, photos, maxCategories, highlights, adsRemoved] =
    await Promise.all([
      businessDetail(businessId),
      serviceArea(businessId),
      businessCategories(),
      gallery(businessId),
      categoryLimit(),
      // TASK-325 · the vocabulary the highlights form offers.
      highlightOptions(businessId),
      // TASK-326 · the ad server's answer for this listing's own page.
      competitorAdsRemoved(businessId),
    ]);
  const ownVideos = photos.ok ? videosOf(photos.data) : [];

  // The attribute families are narrowed to the listing's primary category
  // (`TAX-3`), so a restaurant is asked about outdoor seating and a dentist is
  // not. Only knowable once the listing has been read.
  const groups = await attributeTree(
    detail.ok ? (detail.data.primaryCategoryId ?? undefined) : undefined,
  );

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      {detail.ok ? (
        <>
          <ListingEditor
            businessId={businessId}
            detail={detail.data}
            csrfField={<CsrfField />}
            readOnly={false}
          />

          <Panel title={t('categories')}>
            {categories.ok ? (
              <CategoryForm
                businessId={businessId}
                categories={categories.data}
                selectedIds={detail.data.categoryIds}
                primaryId={detail.data.primaryCategoryId}
                maxCategories={maxCategories}
                csrfField={<CsrfField />}
                readOnly={false}
              />
            ) : (
              <ReadNotice reason={categories.reason} />
            )}
          </Panel>

          <Panel title={t('attributes')}>
            {groups.ok ? (
              <AttributeForms
                businessId={businessId}
                groups={groups.data}
                answers={detail.data.attributes}
                csrfField={<CsrfField />}
                readOnly={false}
              />
            ) : (
              <ReadNotice reason={groups.reason} />
            )}
          </Panel>

          {/*
           * P82b · §25 row 1. Here rather than on a section of its own, because
           * the logo, the custom button and the slideshow are the **listing's
           * own presentation** — `permission.business.edit`, beside the photos
           * and the highlights — while a post and an album are Marketing's.
           * The panel is drawn whether or not the plan includes branding: the
           * write's `can()` needs the listing's categories, which the guard
           * puts on the write request alone, so nothing here could decide in
           * advance and a form hidden on a guess would be hidden from
           * businesses that do hold the key.
           */}
          <Panel title={tu('title')} description={tu('subtitle')}>
            <BrandingForm
              businessId={businessId}
              csrfField={<CsrfField />}
              photos={photos.ok ? toPhotoOptions(imagesOf(photos.data)) : []}
              videos={toPhotoOptions(ownVideos)}
              logoMediaId={detail.data.logoMediaId ?? null}
              cta={detail.data.cta ?? null}
              slideshowMediaIds={detail.data.slideshowMediaIds ?? []}
              slideshowVideoId={slideshowVideoOf(
                detail.data.slideshowMediaIds ?? [],
                ownVideos.map((video) => video.id),
              )}
              brandingLive={detail.data.upgrades?.branding ?? false}
              ctaOptions={Object.fromEntries(
                CUSTOM_CTA_ACTIONS.map((action) => [action, tc(action)]),
              )}
            />
            {/*
             * TASK-326 · said only while the listing holds the right, by the
             * question the ad server itself asks — never from a plan's name.
             * Without the right nothing is drawn: this is not an upsell.
             */}
            {adsRemoved ? (
              <p data-slot="competitor-ads-removed" className="mt-4 text-sm text-foreground-muted">
                {tu('competitorAdsRemoved')}
              </p>
            ) : null}
          </Panel>

          <Panel title={t('highlights')}>
            {/*
             * `business.highlight_keys` ships empty because feature map §7
             * gives the Super Admin "highlight definitions" and names none of
             * them. Until an administrator writes the list there is genuinely
             * nothing to choose, and saying so beats an empty control.
             */}
            {!highlights.ok ? (
              <ReadNotice reason={highlights.reason} />
            ) : highlights.data.options.length === 0 && highlights.data.selected.length === 0 ? (
              <EmptyNotice>{t('highlightsEmpty')}</EmptyNotice>
            ) : (
              <HighlightsForm
                businessId={businessId}
                options={highlights.data.options}
                selected={highlights.data.selected}
                csrfField={<CsrfField />}
              />
            )}
          </Panel>
        </>
      ) : (
        <Panel title={t('identity')}>
          <ReadNotice reason={detail.reason} />
        </Panel>
      )}

      <Panel title={t('serviceArea')}>
        {area.ok ? (
          <ServiceAreaForm
            businessId={businessId}
            area={area.data}
            csrfField={<CsrfField />}
            readOnly={false}
          />
        ) : (
          <ReadNotice reason={area.reason} />
        )}
      </Panel>

      <Panel title={t('changes')}>
        <ChangeRequestForm businessId={businessId} csrfField={<CsrfField />} readOnly={false} />
      </Panel>
    </>
  );
}
