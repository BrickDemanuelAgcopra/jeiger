/**
 * The listing's photo gallery (`MED-1`, feature map §17).
 *
 * `permission.business.edit` rather than a media permission of its own: the
 * gallery is part of the listing, and the catalogue has no business-side media
 * permission because there is nothing about photos a Manager should be able to
 * do that they cannot do to the description.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { GalleryEditor } from '@/components/media/gallery-editor';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { gallery } from '@/lib/server/media';
import { membership } from '@/lib/server/memberships';

const EDIT = 'permission.business.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('media');
  return { title: t('title') };
}

export default async function MediaPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('media')]);
  if (mine === undefined) notFound();
  if (!can(mine, EDIT)) return <PermissionRequired permission={EDIT} />;

  const items = await gallery(businessId);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('title')}>
        {items.ok ? (
          <GalleryEditor businessId={businessId} items={items.data} csrfField={<CsrfField />} />
        ) : (
          <ReadNotice reason={items.reason} />
        )}
      </Panel>
    </>
  );
}
