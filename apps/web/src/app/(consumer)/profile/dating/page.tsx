/**
 * `/profile/dating` — the dating extension (`PROF-2`, `PROF-3`, feature map §2).
 *
 * Every field on this page comes from `GET /profile-fields`, already resolved
 * for the caller's country, and every option from the catalogue that field
 * names. Nothing about gender, orientation, intentions or prompts is written in
 * this app — which is what `PROF-3` means by "every field is catalog-driven
 * from Super Admin".
 *
 * On a fresh installation most of it renders as "no options catalogued yet",
 * because every seeded options list ships empty and nothing seeds the content
 * catalogues. That is the same arrangement `TAX-3`'s business attributes have,
 * and it is visible rather than hidden so the console does not look broken.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { DatingForm } from '@/components/profile/dating-form';
import { toSections } from '@/lib/profile-form';
import { csrfToken } from '@/lib/server/csrf';
import { catalogsFor, myProfile, profileFields } from '@/lib/server/profile';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('profile.dating');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function DatingProfilePage(): Promise<React.JSX.Element> {
  const [t, profile, fields, csrf] = await Promise.all([
    getTranslations('profile.dating'),
    myProfile(),
    profileFields(),
    csrfToken(),
  ]);

  if (profile === null) {
    redirect(`/login?next=${encodeURIComponent('/profile/dating')}`);
  }

  // Only the catalogues these fields actually name, fetched concurrently and
  // de-duplicated — `interests` backs two fields and is one request.
  const catalogs = await catalogsFor(fields);

  const sections = toSections(fields, catalogs);
  const values = Object.fromEntries(profile.fields.map((entry) => [entry.fieldKey, entry.value]));

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/profile">{t('backToProfile')}</Link>
        </Button>
      </div>

      <p className="type-body-sm text-foreground-muted">{t('intro')}</p>

      <DatingForm sections={sections} values={values} csrf={csrf} />
    </div>
  );
}
