/**
 * `/organizations/new` — found an enterprise organization (P101e · `ADS-3`).
 * Nothing is asked first: the write is `@Requires('enterprise.organizations')`
 * and its refusal is worded by the `can()` step.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { CreateOrganizationForm } from '@/components/organizations/organization-forms';
import { PageHeader } from '@/components/panel';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.create');
  return { title: t('title') };
}

export default async function NewOrganizationPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('organizations.create');

  return (
    <main id="main" className="mx-auto w-full max-w-3xl space-y-6 px-4 py-12">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <CreateOrganizationForm csrfField={<CsrfField />} />
    </main>
  );
}
