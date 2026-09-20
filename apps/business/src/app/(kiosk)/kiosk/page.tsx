/**
 * The self check-in kiosk (P81b · `RST-1`; feature map §22 row 4).
 *
 * ## Outside the dashboard, deliberately
 *
 * Its own route group, so it inherits no sidebar, no listing switcher and no
 * impersonation banner. A tablet bolted to a counter must show a restaurant's
 * guests exactly two things, and a customer who found a "Billing" link on it
 * would be one tap from a page nobody meant them to see.
 *
 * It is also in `PUBLIC_PREFIXES`: a kiosk is a **device, not a person** and
 * has no session to redirect to a sign-in form with. Its credential is the
 * device token in an `HttpOnly` cookie, and the API's `KioskGuard` is the
 * whole of the authentication.
 *
 * ## `noindex`
 *
 * Nothing here is a page anybody should reach from a search engine, and the
 * sign-in form is a box that takes a credential.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import {
  KioskScreen,
  KioskSignIn,
  type KioskScreenCopy,
} from '@/components/reservations/kiosk-screen';
import { kioskSession, kioskToken } from '@/lib/server/kiosk';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('kiosk');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function KioskPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('kiosk');

  const copy: KioskScreenCopy = {
    signInTitle: t('signInTitle'),
    signInBody: t('signInBody'),
    token: t('token'),
    signIn: t('signIn'),
    signOut: t('signOut'),
    joinTitle: t('joinTitle'),
    joinBody: t('joinBody'),
    guestName: t('guestName'),
    partySize: t('partySize'),
    phone: t('phone'),
    phoneHint: t('phoneHint'),
    note: t('note'),
    join: t('join'),
    joined: t('joined'),
    position: t('position'),
    wait: t('wait'),
    smsOn: t('smsOn'),
    smsOff: t('smsOff'),
    checkInTitle: t('checkInTitle'),
    checkInBody: t('checkInBody'),
    code: t('code'),
    checkIn: t('checkIn'),
    checkedIn: t('checkedIn'),
    waiting: t('waiting'),
    closed: t('closed'),
  };

  const token = await kioskToken();
  if (token === undefined) return <KioskSignIn csrfField={<CsrfField />} copy={copy} />;

  const session = await kioskSession(token);
  if (!session.ok) {
    /*
     * A revoked or mistyped kiosk is `signed_out`, and the honest thing is the
     * sign-in form again — there is nothing for the person holding the tablet
     * to do but enter a new token. An outage is a sentence rather than a form,
     * because entering the token again would not help.
     */
    return session.reason === 'signed_out' ? (
      <KioskSignIn csrfField={<CsrfField />} copy={copy} />
    ) : (
      <div className="mx-auto max-w-md space-y-2 p-6">
        <h1 className="type-h2">{t('title')}</h1>
        <p className="text-sm" data-testid="kiosk-unavailable">
          {session.message ?? t('unavailable')}
        </p>
      </div>
    );
  }

  return <KioskScreen session={session.data} csrfField={<CsrfField />} copy={copy} />;
}
