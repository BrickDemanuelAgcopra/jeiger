/**
 * `/settings/security` — second factors, passkeys and devices (`AUTH-4`).
 *
 * The platform refuses to remove an account's last credential, and that rule is
 * enforced in `apps/api` and rendered here rather than predicted: a client that
 * decided for itself which button to disable would be a second implementation
 * of a security rule, and the two would drift.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { DeviceList } from '@/components/settings/device-list';
import { csrfToken } from '@/lib/server/csrf';
import { mfaStatus, sessions } from '@/lib/server/account';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.security');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function SecuritySettingsPage(): Promise<React.JSX.Element> {
  const [t, signedIn, mfa, deviceSessions, csrf] = await Promise.all([
    getTranslations('settings.security'),
    hasSessionCookie(),
    mfaStatus(),
    sessions(),
    csrfToken(),
  ]);

  if (!signedIn || mfa === null) {
    redirect(`/login?next=${encodeURIComponent('/settings/security')}`);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/settings">{t('backToSettings')}</Link>
        </Button>
      </div>

      <section
        aria-labelledby="factors-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="factors-heading" className="type-h3">
          {t('factorsHeading')}
        </h2>

        <dl className="flex flex-col gap-1">
          <div className="flex gap-2">
            <dt className="type-caption text-foreground-subtle">{t('totp')}</dt>
            <dd className="type-caption text-foreground">{mfa.totpEnabled ? t('on') : t('off')}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="type-caption text-foreground-subtle">{t('passkeys')}</dt>
            <dd className="type-caption text-foreground">{mfa.passkeys.length}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="type-caption text-foreground-subtle">{t('policy')}</dt>
            <dd className="type-caption text-foreground">{t(`policies.${mfa.policy}`)}</dd>
          </div>
        </dl>

        {/*
          Enrolling a TOTP factor or a passkey is a multi-step flow with a QR
          code and a `navigator.credentials` call in the middle, and the API's
          routes for both already exist. The screens that drive them are not
          this prompt's — what is, is that the state is visible and the devices
          are revocable, which is feature map §1's "Session & device
          administration" row. PRD §12.
        */}
        <p className="type-body-sm text-foreground-muted">{t('enrolElsewhere')}</p>
      </section>

      <section
        aria-labelledby="devices-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="devices-heading" className="type-h3">
          {t('devicesHeading')}
        </h2>
        <DeviceList sessions={deviceSessions} csrf={csrf} />
      </section>
    </div>
  );
}
