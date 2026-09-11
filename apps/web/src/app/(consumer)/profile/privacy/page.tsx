/**
 * `/profile/privacy` — `PROF-5`, feature map §2.
 *
 * Two different stores, on one page because they are one question to the person
 * answering it: `profiles.privacy_json` holds the three hide switches and the DM
 * control, and `profile_field_values.visibility` holds one value per answer —
 * "the only place it can express 'ethnicity hidden, occupation public'".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { PrivacyForm } from '@/components/profile/privacy-form';
import { csrfToken } from '@/lib/server/csrf';
import { myProfile } from '@/lib/server/profile';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('profile.privacy');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function ProfilePrivacyPage(): Promise<React.JSX.Element> {
  const [t, profile, csrf] = await Promise.all([
    getTranslations('profile.privacy'),
    myProfile(),
    csrfToken(),
  ]);

  if (profile === null) {
    redirect(`/login?next=${encodeURIComponent('/profile/privacy')}`);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/profile">{t('backToProfile')}</Link>
        </Button>
      </div>

      <PrivacyForm privacy={profile.privacy} fields={profile.fields} csrf={csrf} />
    </div>
  );
}
