/**
 * `/verify-email` — confirm an address with the emailed code (`AUTH-3`,
 * TASK-306, PRD §12 q1509).
 *
 * Reached three ways:
 *
 * - **Right after registering, signed in.** The account's own address is known,
 *   so the page asks only for the code and goes on to the profile, or to the
 *   page they registered from (`?next=`, TASK-132), when it is right.
 * - **Signed out.** It asks for the address first, and never says whether that
 *   address has an account.
 * - **With `?token=`**, from a link mailed before codes replaced them. It
 *   verifies on render and reports the outcome.
 *
 * A confirmed account has nothing to do here and is sent on, whichever device
 * confirmed it. `VerifyEmailWatcher` keeps asking while this page is open, which
 * is what moves a waiting laptop on after a phone did the confirming.
 *
 * ## Verifying during a GET, and why that is acceptable here
 *
 * A state change on a page load is normally wrong. It is right for `?token=`
 * because the link *is* the credential: it is single-use, expiring and
 * unguessable, and the API answers 410 for "unknown, expired or already used" —
 * the three deliberately being indistinguishable so the endpoint is not an
 * oracle.
 */

import type { Metadata, Route } from 'next';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Button } from '@jeiger/ui';

import { verifyEmailAction } from '@/actions/auth.actions';
import { VerifyEmailForm, VerifyEmailSignedOut } from '@/components/auth/verify-email-forms';
import { SessionRefresher } from '@/components/session/session-refresher';
import { emailVerificationStatus } from '@/lib/server/account';
import { csrfToken } from '@/lib/server/csrf';
import { AFTER_SIGN_IN, AFTER_VERIFY, safeReturnTo } from '@/lib/routes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.verifyEmail');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function VerifyEmailPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, params, csrf] = await Promise.all([
    getTranslations('auth.verifyEmail'),
    searchParams,
    csrfToken(),
  ]);

  const raw = params['token'];
  const token = typeof raw === 'string' ? raw : undefined;

  if (token !== undefined) {
    const result = await verifyEmailAction(token);

    return (
      <div className="flex flex-col gap-5">
        {/* The heading reports the outcome: "Verify your email" above "Your
            email is verified" reads as a request still to be done. */}
        <h1 className="type-h2">{result.ok ? t('verifiedTitle') : t('failedTitle')}</h1>
        <output className="block text-sm">{result.ok ? t('verified') : t('failed')}</output>
        <Button asChild>
          <Link href={result.ok ? AFTER_SIGN_IN : '/verify-email'}>
            {result.ok ? t('continue') : t('requestNew')}
          </Link>
        </Button>
      </div>
    );
  }

  const status = await emailVerificationStatus();
  const rawNext = params['next'];
  const asked = safeReturnTo(typeof rawNext === 'string' ? rawNext : undefined);
  const next = asked === AFTER_SIGN_IN ? undefined : asked;

  // Nothing left to confirm: done already, or an account registered by phone.
  if (status !== null && (status.verified || status.email === null)) {
    redirect((next ?? AFTER_VERIFY) as Route);
  }

  if (status === null || status.email === null) {
    return (
      <div className="flex flex-col gap-5">
        {/* A laptop that slept past its access token renews here and gets the
            signed-in page back. Does nothing for somebody with no session. */}
        <SessionRefresher />
        <h1 className="type-h2">{t('title')}</h1>
        <VerifyEmailSignedOut csrf={csrf} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* A mail can take longer than an access token lives. */}
      <SessionRefresher />
      <h1 className="type-h2">{t('title')}</h1>
      <p className="text-sm break-words">
        {t('checkInbox', { email: status.email, length: status.codeLength })}
      </p>
      <VerifyEmailForm
        csrf={csrf}
        codeLength={status.codeLength}
        resendCooldownSeconds={status.resendCooldownSeconds}
        next={next}
      />
      {next === undefined ? null : (
        <Button asChild variant="secondary">
          <Link href={next as Route}>{t('continueToNext')}</Link>
        </Button>
      )}
    </div>
  );
}
