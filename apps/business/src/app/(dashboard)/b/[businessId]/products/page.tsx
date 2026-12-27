/**
 * The product catalogue (`BIZ-3`).
 *
 * The **management** view, so every status is here — drafts, things in the
 * moderation queue, archived rows. A catalogue screen that showed only what is
 * live would hide the thing somebody is in the middle of.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, Button } from '@jeiger/ui';

import { EmptyNotice, PageHeader, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { membership } from '@/lib/server/memberships';
import { products } from '@/lib/server/products';
import { fromMinorUnits } from '@/lib/product-form';

const MANAGE = 'permission.product.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('products');
  return { title: t('title') };
}

export default async function ProductsPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('products')]);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const page = await products(businessId, { limit: 100 });

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <Button asChild>
            <Link href={businessPath(businessId, 'products/new') as Route}>{t('new')}</Link>
          </Button>
        }
      />

      <Panel title={t('title')}>
        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : page.data.items.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <TableScroll>
            <table className="w-full border-collapse text-sm max-md:block md:min-w-[42rem]">
              <caption className="sr-only">{t('title')}</caption>
              <thead className="max-md:hidden">
                <tr className="border-b border-border text-left">
                  <th scope="col" className="py-2 pr-4 font-medium">
                    {t('name')}
                  </th>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    {t('price')}
                  </th>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    {t('stock')}
                  </th>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    {t('status')}
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    {t('featured')}
                  </th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {page.data.items.map((product) => (
                  <tr
                    key={product.id}
                    className="border-b border-border last:border-0 max-md:flex max-md:flex-wrap max-md:items-center max-md:py-2"
                  >
                    <td className="py-2 pr-4 max-md:w-full max-md:pr-0">
                      <Link
                        href={businessPath(businessId, `products/${product.id}`) as Route}
                        className="text-link underline underline-offset-2"
                      >
                        {product.name}
                      </Link>
                    </td>
                    <td className="py-2 pr-4 font-mono">
                      {product.priceMinor === null
                        ? '—'
                        : `${fromMinorUnits(product.priceMinor)} ${product.currency}`}
                    </td>
                    <td className="py-2 pr-4">{t(`stockStatuses.${product.stockStatus}`)}</td>
                    <td className="py-2 pr-4">
                      <Badge size="sm">{t(`statuses.${product.status}`)}</Badge>
                    </td>
                    <td className="py-2 max-md:empty:hidden">
                      {product.featured ? (
                        <Badge size="sm" tone="ember">
                          {t('featured')}
                        </Badge>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </Panel>
    </>
  );
}
