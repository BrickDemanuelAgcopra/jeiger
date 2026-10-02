/**
 * One upload (P101e): the dry run's problems by record and column, the rows
 * it would change, apply or discard while it is open, and the per-row results
 * once applied.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { gateOrganization } from '@/components/organizations/organization-gate';
import {
  ImportDecision,
  ImportProblems,
  ImportResults,
  ImportRows,
} from '@/components/organizations/organization-imports';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { ORGANIZATION_EDIT, organizationConsolePath } from '@/lib/organization-nav';
import { importOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.bulk');
  return { title: t('title') };
}

export default async function OrganizationUploadPage({
  params,
}: {
  readonly params: Promise<{ organizationId: string; importId: string }>;
}): Promise<React.JSX.Element> {
  const { organizationId, importId } = await params;
  const gate = await gateOrganization(organizationId, ORGANIZATION_EDIT);
  if (!gate.ok) return gate.page;

  const [t, format, upload] = await Promise.all([
    getTranslations('organizations.upload'),
    getFormatter(),
    importOf(organizationId, importId),
  ]);
  if (!upload.ok) {
    if (upload.reason === 'not_found') notFound();
    return <ReadNotice reason={upload.reason} />;
  }

  return (
    <>
      <PageHeader
        title={t('title', { date: format.dateTime(new Date(upload.data.createdAt), 'short') })}
        actions={
          <Link
            href={organizationConsolePath(organizationId, 'bulk') as Route}
            prefetch={false}
            className="text-sm text-link underline underline-offset-2"
          >
            {t('back')}
          </Link>
        }
      />
      {upload.data.results === null ? null : (
        <Panel title={t('resultsTitle')}>
          <ImportResults upload={upload.data} />
        </Panel>
      )}
      <Panel title={t('problemsTitle')}>
        <ImportProblems upload={upload.data} />
      </Panel>
      <Panel title={t('rowsTitle')}>
        <ImportRows upload={upload.data} />
      </Panel>
      <ImportDecision
        organizationId={organizationId}
        upload={upload.data}
        csrfField={<CsrfField />}
      />
    </>
  );
}
