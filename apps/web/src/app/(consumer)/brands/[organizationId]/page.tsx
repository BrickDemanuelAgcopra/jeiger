/**
 * A brand's public page and its store locator (TASK-336 · `ADS-5`, PRD §12 q973).
 *
 * Open to a signed-out visitor, like a listing's page: the brand's name and
 * words, then its live locations, each a link to its own listing. With a
 * point in the address (`?lat=&lon=`) they are nearest first.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { BrandLocator } from '@/components/organizations/brand-locator';
import { glassPanel } from '@/lib/glass';
import { kilometresOf, originOf } from '@/lib/organization-page';
import { organizationPage } from '@/lib/server/organization-page';

interface PageProps {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { organizationId } = await params;
  const found = await organizationPage(organizationId, null);
  if (found === null) return { title: 'Not found', robots: { index: false } };
  return {
    title: found.name,
    ...(found.description === null ? {} : { description: found.description }),
  };
}

export default async function BrandPage({
  params,
  searchParams,
}: PageProps): Promise<React.JSX.Element> {
  const [{ organizationId }, query, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('brandPage'),
    getFormatter(),
  ]);
  const origin = originOf(query['lat'], query['lon']);
  const found = await organizationPage(organizationId, origin);
  if (found === null) notFound();

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{found.name}</h1>
        {found.description === null ? null : (
          <p className="text-foreground-muted">{found.description}</p>
        )}
        <p className="text-sm text-foreground-subtle">
          {t('count', { count: found.locationCount })}
        </p>
      </header>

      <section aria-labelledby="brand-locations" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="brand-locations" className="type-h2">
            {origin === null ? t('locations') : t('nearest')}
          </h2>
          <BrandLocator located={origin !== null} />
        </div>

        {found.locations.length === 0 ? (
          <p className={glassPanel('p-5 text-foreground-muted')}>{t('none')}</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2" data-testid="brand-locations">
            {found.locations.map((location) => (
              <li key={location.businessId} className={glassPanel('flex flex-col gap-1 p-4')}>
                <Link
                  href={`/biz/${location.slug}` as Route}
                  className="type-h3 text-link underline underline-offset-2"
                >
                  {location.name}
                </Link>
                {location.addressLine === null ? null : (
                  <span className="text-sm text-foreground-muted">{location.addressLine}</span>
                )}
                {location.distanceMetres === null ? null : (
                  <span className="text-sm text-foreground-subtle" data-testid="brand-distance">
                    {t('away', {
                      distance: format.number(kilometresOf(location.distanceMetres), {
                        style: 'unit',
                        unit: 'kilometer',
                        unitDisplay: 'short',
                      }),
                    })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {found.locationCount > found.locations.length ? (
          <p className="text-sm text-foreground-subtle">
            {t('more', { shown: found.locations.length, count: found.locationCount })}
          </p>
        ) : null}
      </section>
    </div>
  );
}
