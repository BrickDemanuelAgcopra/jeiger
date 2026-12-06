/**
 * `/verify-email` — consume a verification link, or offer to resend one
 * (`AUTH-3`).
 *
 * One page with two modes, because it is reached two ways:
 *
 * - **With `?token=`**, from the email. It verifies immediately on render and
 *   reports the outcome. There is no button to press: making somebody click
 *   "confirm" after they already clicked a link in their inbox is a second step
 *   that proves nothing.
 * - **Without one**, right after registering. It says the email is on its way
 *   and offers to send it again — with one press when signed in (registering
 *   signs you in, so the address is never asked for twice, TASK-265), and with
 *   an address box only for somebody signed out.
 *
 * ## Verifying during a GET, and why that is acceptable here
 *
 * A state change on a page load is normally wrong. It is right in this one case
 * because the link *is* the credential: it is single-use, expiring and
 * unguessable, and the API answers 410 for "unknown, expired or already used" —
 * the three deliberately being indistinguishable so the endpoint is not an
 * oracle. Requiring a POST would mean an email client's prefetcher could not
 * break it, which is a real argument — and is why the token is single-use
 * rather than idempotent: a prefetch that consumes it still lands the user on a
 * "verified" page.
 */

import type { Metadata, Route } from 'next';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { Button } from '@jeiger/ui';

import { verifyEmailAction } from '@/actions/auth.actions';
import { ResendVerification } from '@/components/auth/resend-verification';
import { csrfToken } from '@/lib/server/csrf';
import { hasSessionCookie } from '@/lib/server/session';
import { AFTER_SIGN_IN, safeReturnTo } from '@/lib/routes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.verifyEmail');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function VerifyEmailPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, params, csrf, signedIn] = await Promise.all([
    getTranslations('auth.verifyEmail'),
    searchParams,
    csrfToken(),
    hasSessionCookie(),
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

  /*
   * TASK-132 · registering signed this visitor in already, so the page they
   * registered from (`?next=`, validated again) is one press away. Verifying
   * can wait for the email; nothing on that page needs it first.
   */
  const rawNext = params['next'];
  const next = safeReturnTo(typeof rawNext === 'string' ? rawNext : undefined);

  return (
    <div className="flex flex-col gap-5">
      <h1 className="type-h2">{t('title')}</h1>
      <p className="text-sm">{signedIn ? t('checkInbox') : t('enterAddress')}</p>
      <ResendVerification csrf={csrf} signedIn={signedIn} />
      {next === AFTER_SIGN_IN ? null : (
        <Button asChild variant="secondary">
          <Link href={next as Route}>{t('continueToNext')}</Link>
        </Button>
      )}
    </div>
  );
}
