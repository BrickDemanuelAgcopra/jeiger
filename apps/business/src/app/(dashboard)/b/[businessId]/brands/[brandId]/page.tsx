/**
 * One brand this business operates (TASK-107f · `MON-4`; P107a's
 * `/businesses/:id/brands/:brandId[/domains|/settings|/features]`; ADR-011).
 *
 * - **Standing** — said, never moved: activating, suspending and retiring a
 *   brand are JEIGER's (`/admin/brands`), so the page names the state and,
 *   for a suspended or retired brand, the reason JEIGER gave.
 * - **Domains** — each with the TXT record to publish, Verify while pending,
 *   Remove; claim another (the `white_label` switch is asked by the API here
 *   and refused in words when it is off).
 * - **Theme** — the four `site.*` settings, the brand's own value or the
 *   core's, each box read by its key's catalogue schema before any request.
 * - **Feature set** — a box per catalogued flag, ticked when it is off here.
 *
 * A retired brand draws the record and no control (`brandWritable`). A brand
 * another business operates is the API's `not_found`, said like one that does
 * not exist (ADR-011 §6).
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import { FLAG_KEYS } from '@jeiger/contracts';

import {
  DomainClaimForm,
  DomainControls,
  FeatureSetForm,
  ThemeSettingForm,
} from '@/components/brands/brand-forms';
import { BrandsHeader } from '@/components/brands/brands-header';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import {
  BRANDS_PERMISSION,
  BRAND_TONES,
  DOMAIN_TONES,
  brandReportsPath,
  brandWritable,
  brandsPath,
  domainVerifiable,
  isId,
} from '@/lib/brands-view';
import { can } from '@/lib/membership';
import {
  operatedBrand,
  operatedBrandDomains,
  operatedBrandFeatures,
  operatedBrandSettings,
} from '@/lib/server/brands';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('brands');
  return { title: t('brand.title') };
}

const LINK = 'text-link underline underline-offset-2';

export default async function BrandPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; brandId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, brandId: rawBrandId }, query] = await Promise.all([params, searchParams]);
  const brandId = decodeURIComponent(rawBrandId);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, BRANDS_PERMISSION)) return <PermissionRequired permission={BRANDS_PERMISSION} />;

  const t = await getTranslations('brands');
  const back = { href: brandsPath(businessId), label: t('back') };
  if (!isId(brandId)) {
    return (
      <div className="flex flex-col gap-6">
        <BrandsHeader title={t('brand.title')} back={back} />
        <EmptyNotice>
          <span data-testid="brand-missing">{t('brand.missing')}</span>
        </EmptyNotice>
      </div>
    );
  }

  const brand = await operatedBrand(businessId, brandId);
  if (!brand.ok) {
    return (
      <div className="flex flex-col gap-6">
        <BrandsHeader title={t('brand.title')} back={back} />
        {brand.reason === 'not_found' ? (
          <EmptyNotice>
            <span data-testid="brand-missing">{t('brand.missing')}</span>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={brand.reason} />
        )}
      </div>
    );
  }

  const current = brand.data;
  const writable = brandWritable(current.state);
  const [format, domains, settings, features] = await Promise.all([
    getFormatter(),
    operatedBrandDomains(businessId, brandId),
    operatedBrandSettings(businessId, brandId),
    operatedBrandFeatures(businessId, brandId),
  ]);
  const csrf = <CsrfField />;
  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  const retired = (
    <output className="block text-sm text-foreground-muted" data-testid="brand-retired">
      {t('brand.retiredNote')}
    </output>
  );

  return (
    <div className="flex flex-col gap-6">
      <BrandsHeader title={current.name} back={back} done={query['done']} />

      <Panel title={t('brand.standing')}>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          <dt className="text-foreground-muted">{t('brand.state')}</dt>
          <dd className="flex flex-col items-start gap-1">
            <Badge
              size="sm"
              tone={BRAND_TONES[current.state]}
              data-testid="brand-state"
              data-state={current.state}
            >
              {t(`states.${current.state}`)}
            </Badge>
            <span className="text-foreground-muted">{t(`stateText.${current.state}`)}</span>
          </dd>
          {current.stateReason === null ? null : (
            <>
              <dt className="text-foreground-muted">{t('brand.reason')}</dt>
              <dd data-testid="brand-reason">{current.stateReason}</dd>
            </>
          )}
          <dt className="text-foreground-muted">{t('brand.slug')}</dt>
          <dd>
            <code>{current.slug}</code>
          </dd>
          <dt className="text-foreground-muted">{t('brand.country')}</dt>
          <dd>{current.defaultCountry}</dd>
          <dt className="text-foreground-muted">{t('brand.since')}</dt>
          <dd>{day(current.createdAt)}</dd>
        </dl>
        <p className="mt-3 text-sm text-foreground-muted">{t('brand.jeigerMoves')}</p>
        <p className="mt-3 text-sm">
          <Link
            href={brandReportsPath(businessId, brandId) as Route}
            prefetch={false}
            className={LINK}
            data-testid="brand-reports-link"
          >
            {t('brand.reports')}
          </Link>
        </p>
      </Panel>

      <Panel title={t('domains.heading')} description={t('domains.hint')}>
        <div className="flex flex-col gap-4">
          {!domains.ok ? (
            <ReadNotice reason={domains.reason} />
          ) : (
            <DataTable
              caption={t('domains.heading')}
              empty={t('domains.empty')}
              columns={[
                { key: 'hostname', header: t('domains.columns.hostname') },
                { key: 'state', header: t('domains.columns.state') },
                { key: 'record', header: t('domains.columns.record') },
                ...(writable
                  ? [{ key: 'controls' as const, header: t('domains.columns.controls') }]
                  : []),
              ]}
              rows={domains.data.items.map((domain) => ({
                key: domain.id,
                cells: {
                  hostname: (
                    <code data-testid={`brand-domain-${domain.id}`}>{domain.hostname}</code>
                  ),
                  state: (
                    <span className="flex flex-col items-start gap-1">
                      <Badge
                        size="sm"
                        tone={DOMAIN_TONES[domain.state]}
                        data-testid={`brand-domain-state-${domain.id}`}
                        data-state={domain.state}
                      >
                        {t(`domains.states.${domain.state}`)}
                      </Badge>
                      {domain.verifiedAt === null ? null : (
                        <span className="text-xs text-foreground-muted">
                          {t('domains.verifiedOn', { day: day(domain.verifiedAt) })}
                        </span>
                      )}
                    </span>
                  ),
                  record: (
                    <span className="flex flex-col gap-0.5 text-xs">
                      <span>
                        {t('domains.txtName')} <code>{domain.challengeName}</code>
                      </span>
                      <span>
                        {t('domains.txtValue')}{' '}
                        <code data-testid={`brand-domain-challenge-${domain.id}`}>
                          {domain.challengeValue}
                        </code>
                      </span>
                    </span>
                  ),
                  controls: (
                    <DomainControls
                      businessId={businessId}
                      brandId={brandId}
                      domainId={domain.id}
                      hostname={domain.hostname}
                      verifiable={domainVerifiable(domain.state)}
                      csrfField={csrf}
                    />
                  ),
                },
              }))}
            />
          )}
          <p className="text-sm text-foreground-muted">{t('domains.notProvisioned')}</p>
          {writable ? (
            <DomainClaimForm businessId={businessId} brandId={brandId} csrfField={csrf} />
          ) : (
            retired
          )}
        </div>
      </Panel>

      <Panel title={t('theme.heading')} description={t('theme.hint')}>
        {!settings.ok ? (
          <ReadNotice reason={settings.reason} />
        ) : writable ? (
          <div className="grid gap-6 md:grid-cols-2">
            {settings.data.items.map((setting) => (
              <ThemeSettingForm
                key={setting.key}
                businessId={businessId}
                brandId={brandId}
                setting={setting}
                csrfField={csrf}
              />
            ))}
          </div>
        ) : (
          retired
        )}
      </Panel>

      <Panel title={t('features.heading')} description={t('features.hint')}>
        {!features.ok ? (
          <ReadNotice reason={features.reason} />
        ) : writable ? (
          <FeatureSetForm
            businessId={businessId}
            brandId={brandId}
            flags={FLAG_KEYS.map((flag) => ({ key: flag.key, description: flag.description }))}
            disabled={features.data.disabled}
            csrfField={csrf}
          />
        ) : (
          <div className="flex flex-col gap-2 text-sm">
            <p data-testid="brand-features-off">
              {features.data.disabled.length === 0
                ? t('features.noneOff')
                : t('features.off', { flags: features.data.disabled.join(', ') })}
            </p>
            {retired}
          </div>
        )}
      </Panel>
    </div>
  );
}
