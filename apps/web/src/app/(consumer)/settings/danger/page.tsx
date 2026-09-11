/**
 * `/settings/danger` — deleting the account (`AUTH-6`, feature map §1).
 *
 * Its own page rather than a section at the bottom of another, because the
 * 28-day banner it renders on success replaces the whole screen — the session
 * has ended by then, and a page that kept its other sections around would be
 * showing controls that no longer work.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { DangerZone } from '@/components/settings/danger-zone';
import { csrfToken } from '@/lib/server/csrf';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.danger');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function DangerSettingsPage(): Promise<React.JSX.Element> {
  const [t, signedIn, csrf] = await Promise.all([
    getTranslations('settings.danger'),
    hasSessionCookie(),
    csrfToken(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/settings/danger')}`);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/settings">{t('backToSettings')}</Link>
        </Button>
      </div>

      {/*
        `MfaStatusResponse` carries no `hasPassword`, so this errs towards
        asking: the server ignores a password on an account that has none, and
        being refused for omitting one you do have is the worse failure.
      */}
      <DangerZone csrf={csrf} hasPassword />
    </div>
  );
}
