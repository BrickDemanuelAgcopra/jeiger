/**
 * Add a business (`BIZ-2`, feature map §8's first row).
 *
 * Submitting files a queue row; the duplicate-detection engine runs at intake,
 * so a listing that already exists comes back to the operator with the
 * candidate beside it rather than becoming a second copy. Nothing is live until
 * somebody approves it.
 */

import type { Metadata } from 'next';
import { getCountries } from 'libphonenumber-js';
import { getLocale, getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { AddBusinessForm } from '@/components/onboarding/business-forms';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { businessCategories, categoryLimit } from '@/lib/server/taxonomy';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('picker');
  return { title: t('add') };
}

export default async function AddBusinessPage(): Promise<React.JSX.Element> {
  const [categories, maxCategories, t, locale] = await Promise.all([
    businessCategories(),
    categoryLimit(),
    getTranslations('picker'),
    getLocale(),
  ]);

  return (
    <>
      <PageHeader title={t('add')} description={t('emptyBody')} />
      <Panel title={t('add')}>
        {categories.ok ? (
          <AddBusinessForm
            categories={categories.data}
            maxCategories={maxCategories}
            countries={countryOptions(locale)}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={categories.reason} />
        )}
      </Panel>
    </>
  );
}

/**
 * Every country a phone number can belong to, named in the viewer's language
 * (TASK-195b). A list rather than a two-letter text box: `US` is what the
 * schema stores, and nobody should have to know that to add their shop.
 */
function countryOptions(locale: string): { code: string; name: string }[] {
  const names = new Intl.DisplayNames([locale], { type: 'region' });
  return getCountries()
    .filter((code) => /^[A-Z]{2}$/u.test(code))
    .map((code) => ({ code, name: names.of(code) ?? code }))
    .toSorted((a, b) => a.name.localeCompare(b.name, locale));
}
