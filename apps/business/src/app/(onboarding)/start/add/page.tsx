/**
 * Add a business (`BIZ-2`, feature map §8's first row).
 *
 * Submitting files a queue row; the duplicate-detection engine runs at intake,
 * so a listing that already exists comes back to the operator with the
 * candidate beside it rather than becoming a second copy. Nothing is live until
 * somebody approves it.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { AddBusinessForm } from '@/components/onboarding/business-forms';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { businessCategories } from '@/lib/server/taxonomy';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('picker');
  return { title: t('add') };
}

export default async function AddBusinessPage(): Promise<React.JSX.Element> {
  const [categories, t] = await Promise.all([businessCategories(), getTranslations('picker')]);

  return (
    <>
      <PageHeader title={t('add')} description={t('emptyBody')} />
      <Panel title={t('add')}>
        {categories.ok ? (
          <AddBusinessForm categories={categories.data} csrfField={<CsrfField />} />
        ) : (
          <ReadNotice reason={categories.reason} />
        )}
      </Panel>
    </>
  );
}
