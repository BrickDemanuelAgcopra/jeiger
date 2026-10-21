/**
 * `/settings/verification` — `VERIFICATION_DEEP_LINK` (P72 · `VER-1`).
 *
 * Every verification notice P70 sends lands here, and so does the Date Mode
 * toggle's `selfie_unverified` sentence. The page reads `GET /me/verification`
 * and the caller's own id (the selfie's owner is the person themselves).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { VERIFICATION_DEEP_LINK } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { VerificationPanel } from '@/components/settings/verification-panel';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused, myVerification } from '@/lib/server/dating';
import { myProfile } from '@/lib/server/profile';
import { ORGANIZER_VERIFICATION_PATH } from '@/lib/organizer-verification-view';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.verification');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function VerificationPage(): Promise<React.JSX.Element> {
  const [t, signedIn, csrf] = await Promise.all([
    getTranslations('settings.verification'),
    hasSessionCookie(),
    csrfToken(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(VERIFICATION_DEEP_LINK)}`);

  const [view, me] = await Promise.all([myVerification(), myProfile()]);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('intro')}</p>
      </div>
      {view === null || isRefused(view) || me === null ? (
        <p className="text-sm">{t('unreadable')}</p>
      ) : (
        <VerificationPanel view={view} userId={me.userId} csrf={csrf} />
      )}
      {/* TASK-094b · `VER-2`: organizer verification is its own page below this one (q436). */}
      <section
        aria-labelledby="organizer-heading"
        className={glassPanel('flex flex-col gap-2 p-5 sm:p-6')}
      >
        <h2 id="organizer-heading" className="type-h3">
          {t('organizer.heading')}
        </h2>
        <p className="type-body-sm text-foreground-muted">{t('organizer.explain')}</p>
        <Link
          href={ORGANIZER_VERIFICATION_PATH}
          className="self-start text-sm font-medium underline underline-offset-2"
        >
          {t('organizer.open')}
        </Link>
      </section>
      <Link href="/settings" className="text-sm underline underline-offset-2">
        {t('back')}
      </Link>
    </div>
  );
}
