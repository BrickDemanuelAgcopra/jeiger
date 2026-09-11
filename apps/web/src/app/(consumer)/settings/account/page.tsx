/**
 * `/settings/account` — the identifiers this account signs in with (`AUTH-3`).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { AccountIdentifiers } from '@/components/settings/account-identifiers';
import { csrfToken } from '@/lib/server/csrf';
import { mfaStatus } from '@/lib/server/account';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.account');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function AccountSettingsPage(): Promise<React.JSX.Element> {
  const [t, signedIn, mfa, csrf] = await Promise.all([
    getTranslations('settings.account'),
    hasSessionCookie(),
    mfaStatus(),
    csrfToken(),
  ]);

  // `mfaStatus` is `null` when the session is gone, which is the check the
  // cookie's presence cannot make.
  if (!signedIn || mfa === null) {
    redirect(`/login?next=${encodeURIComponent('/settings/account')}`);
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
        A social-only account holds no password, and `recoveryCodesRemaining`
        is the only signal on this response that distinguishes an account with
        credentials from one without — `MfaStatusResponse` carries no
        `hasPassword`. Asking for one and being told it is wrong is a worse
        failure than asking for one that is not needed, so this errs towards
        asking: the server ignores it where there is none.
      */}
      <AccountIdentifiers csrf={csrf} hasPassword />
    </div>
  );
}
