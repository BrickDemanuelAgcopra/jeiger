/**
 * `/settings/notifications` — per-category channel switches (`NOT-1`, §32).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { PreferenceGrid } from '@/components/notifications/preference-grid';
import { csrfToken } from '@/lib/server/csrf';
import { preferences } from '@/lib/server/notifications';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.notifications');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function NotificationSettingsPage(): Promise<React.JSX.Element> {
  const [t, signedIn, rows, csrf] = await Promise.all([
    getTranslations('settings.notifications'),
    hasSessionCookie(),
    preferences(),
    csrfToken(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/settings/notifications')}`);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/settings">{t('backToSettings')}</Link>
        </Button>
      </div>

      <PreferenceGrid preferences={rows} csrf={csrf} />
    </div>
  );
}
