/**
 * White-label brands: the brands this business operates (TASK-107f · `MON-4`;
 * feature map §39 "White-label / multi-brand deployments … Brand admin";
 * ADR-011; P107a's `GET /businesses/:id/brands`).
 *
 * Drawn on `permission.brand.manage`, what every route here asks. The page
 * says, before anybody asks, what an operator runs and what stays JEIGER's:
 * a brand is registered, activated, suspended and retired by JEIGER; the
 * operator claims its domains, sets its name, logo, favicon and colours,
 * switches features off on its storefront, and reads its revenue and its
 * share. A business that operates none reads an empty list — the service's
 * own answer for a business whose partner is not a brand partner.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { BrandsHeader } from '@/components/brands/brands-header';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { BRANDS_PERMISSION, BRAND_TONES, brandPath, brandsPath } from '@/lib/brands-view';
import { cursorOf } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import { operatedBrands } from '@/lib/server/brands';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('brands');
  return { title: t('title') };
}

export default async function BrandsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, BRANDS_PERMISSION)) return <PermissionRequired permission={BRANDS_PERMISSION} />;

  const after = cursorOf(query['after']);
  const [t, format, brands] = await Promise.all([
    getTranslations('brands'),
    getFormatter(),
    operatedBrands(businessId, after),
  ]);
  const listPath = brandsPath(businessId);

  return (
    <div className="flex flex-col gap-6">
      <BrandsHeader title={t('title')} description={t('subtitle')} back={null} />

      <Panel title={t('how.heading')}>
        <div className="flex flex-col gap-2 text-sm text-foreground-muted">
          <p>{t('how.storefront')}</p>
          <p>{t('how.jeiger')}</p>
          <p>{t('how.operator')}</p>
          <p>{t('how.domains')}</p>
          <p>{t('how.money')}</p>
        </div>
      </Panel>

      <Panel title={t('list.heading')} description={t('list.hint')}>
        {!brands.ok ? (
          <ReadNotice reason={brands.reason} />
        ) : brands.data.items.length === 0 && after === undefined ? (
          <EmptyNotice>
            <span data-testid="brands-none">{t('list.empty')}</span>
          </EmptyNotice>
        ) : (
          <div className="flex flex-col gap-4">
            <DataTable
              caption={t('list.heading')}
              empty={t('list.empty')}
              columns={[
                { key: 'name', header: t('list.columns.name') },
                { key: 'slug', header: t('list.columns.slug') },
                { key: 'state', header: t('list.columns.state') },
                { key: 'country', header: t('list.columns.country') },
                { key: 'since', header: t('list.columns.since') },
              ]}
              rows={brands.data.items.map((brand) => ({
                key: brand.id,
                cells: {
                  name: (
                    <Link
                      href={brandPath(businessId, brand.id) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                      data-testid={`brand-link-${brand.id}`}
                    >
                      {brand.name}
                    </Link>
                  ),
                  slug: <code>{brand.slug}</code>,
                  state: (
                    <Badge
                      size="sm"
                      tone={BRAND_TONES[brand.state]}
                      data-testid={`brand-state-${brand.id}`}
                      data-state={brand.state}
                    >
                      {t(`states.${brand.state}`)}
                    </Badge>
                  ),
                  country: brand.defaultCountry,
                  since: format.dateTime(new Date(brand.createdAt), { dateStyle: 'medium' }),
                },
              }))}
            />
            {after === undefined && brands.data.nextAfter === null ? null : (
              <nav aria-label={t('list.pages')} className="flex flex-wrap gap-4 text-sm">
                {after === undefined ? null : (
                  <Link href={listPath as Route} prefetch={false} className="text-link underline">
                    {t('firstPage')}
                  </Link>
                )}
                {brands.data.nextAfter === null ? null : (
                  <Link
                    href={`${listPath}?after=${brands.data.nextAfter}` as Route}
                    prefetch={false}
                    className="text-link underline"
                  >
                    {t('nextPage')}
                  </Link>
                )}
              </nav>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}
