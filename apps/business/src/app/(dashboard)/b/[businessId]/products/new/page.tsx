/**
 * Adding a product (`BIZ-3`).
 *
 * The editor with no product. A product's media is owned by `(product, id)`
 * and there is no id to own it until the row exists, so the photos chosen here
 * wait in the browser (`StagedPhotos`) and are uploaded against the new product
 * the moment it is created (TASK-276).
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ProductEditor } from '@/components/products/product-editor';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { productTypes } from '@/lib/server/products';
import { productCategories } from '@/lib/server/taxonomy';

const MANAGE = 'permission.product.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('products');
  return { title: t('new') };
}

export default async function NewProductPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('products')]);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [categories, types] = await Promise.all([productCategories(), productTypes()]);

  return (
    <>
      <PageHeader title={t('new')} description={t('subtitle')} />
      <Panel title={t('new')}>
        {categories.ok ? (
          <ProductEditor
            businessId={businessId}
            categories={categories.data}
            {...(types.ok ? { productTypes: types.data } : {})}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={categories.reason} />
        )}
      </Panel>
    </>
  );
}
