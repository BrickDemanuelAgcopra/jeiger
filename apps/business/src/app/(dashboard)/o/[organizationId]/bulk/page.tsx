/**
 * Bulk updates (P101e · ADR-141) — `permission.business.edit` here. Upload a
 * CSV for a dry run; each upload opens on its own page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { ImportUploadForm } from '@/components/organizations/organization-imports';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import {
  ORGANIZATION_EDIT,
  organizationConsolePath,
  organizationWritable,
} from '@/lib/organization-nav';
import { importsOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.bulk');
  return { title: t('title') };
}

export default async function OrganizationBulkPage({
  params,
}: {
  readonly params: Promise<{ organizationId: string }>;
}): Promise<React.JSX.Element> {
  const { organizationId } = await params;
  const gate = await gateOrganization(organizationId, ORGANIZATION_EDIT);
  if (!gate.ok) return gate.page;

  const [t, tLocations, format, uploads] = await Promise.all([
    getTranslations('organizations.bulk'),
    getTranslations('organizations.locations'),
    getFormatter(),
    importsOf(organizationId),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('dryRun')}>
        {organizationWritable(gate.organization.organization.status) ? (
          <ImportUploadForm organizationId={organizationId} csrfField={<CsrfField />} />
        ) : (
          <p className="text-sm text-foreground-muted">{tLocations('readOnly')}</p>
        )}
      </Panel>
      <Panel title={t('history')}>
        {!uploads.ok ? (
          <ReadNotice reason={uploads.reason} />
        ) : uploads.data.length === 0 ? (
          <EmptyNotice>{t('historyEmpty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border" data-testid="organization-imports">
            {uploads.data.map((upload) => {
              const date = format.dateTime(new Date(upload.createdAt), 'short');
              return (
                <li
                  key={upload.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="space-y-1 text-sm">
                    <Link
                      href={organizationConsolePath(organizationId, `bulk/${upload.id}`) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                    >
                      {t('open', { date })}
                    </Link>
                    <p className="text-xs text-foreground-muted">
                      {t('counts', { rows: upload.rowCount, problems: upload.problemCount })}
                    </p>
                  </div>
                  <Badge size="sm" tone={upload.status === 'applied' ? 'success' : 'neutral'}>
                    {t(`status.${upload.status}`)}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </>
  );
}
