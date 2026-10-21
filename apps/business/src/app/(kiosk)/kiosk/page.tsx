/**
 * The self check-in kiosk (P81b · `RST-1`, the full kiosk P97c · `RST-2`;
 * feature map §22 row 4).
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
 * ## The screen's language is the kiosk's, then the guest's
 *
 * P97c: drawn in the kiosk's own `locale` (unused until now) or in the
 * language a guest tapped (`?lang=`, a closed list from the session), never in
 * the tablet browser's — the restaurant set the kiosk up for its door. A
 * language this app has no catalogue for is not offered (`kiosk-languages.ts`,
 * q876); a kiosk offering none is drawn in the request's language, as before.
 * The sign-in form knows no kiosk yet and is always the request's.
 *
 * ## `noindex`
 *
 * Nothing here is a page anybody should reach from a search engine, and the
 * sign-in form is a box that takes a credential.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { glass } from '@/components/glass';
import {
  KioskScreen,
  KioskSignIn,
  type KioskScreenCopy,
} from '@/components/reservations/kiosk-screen';
import { keyLabel } from '@/lib/floor';
import { kioskLanguageFor, kioskLanguages, languageName } from '@/lib/kiosk-languages';
import { kioskHomePath } from '@/lib/routes';
import { kioskSession, kioskToken } from '@/lib/server/kiosk';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('kiosk');
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** The `kiosk` namespace's translator, in whichever language this screen is drawn in. */
function copyOf(t: (key: string) => string): KioskScreenCopy {
  return {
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
    requests: t('requests'),
    requestsHint: t('requestsHint'),
    email: t('email'),
    emailHint: t('emailHint'),
    emailConsent: t('emailConsent'),
    join: t('join'),
    checkInTitle: t('checkInTitle'),
    checkInBody: t('checkInBody'),
    code: t('code'),
    checkIn: t('checkIn'),
    checkedIn: t('checkedIn'),
    waiting: t('waiting'),
    closed: t('closed'),
    language: t('language'),
  };
}

export default async function KioskPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, requestT] = await Promise.all([searchParams, getTranslations('kiosk')]);

  const token = await kioskToken();
  if (token === undefined) return <KioskSignIn csrfField={<CsrfField />} copy={copyOf(requestT)} />;

  const session = await kioskSession(token);
  if (!session.ok) {
    /*
     * A revoked or mistyped kiosk is `signed_out`, and the honest thing is the
     * sign-in form again — there is nothing for the person holding the tablet
     * to do but enter a new token. An outage is a sentence rather than a form,
     * because entering the token again would not help.
     */
    return session.reason === 'signed_out' ? (
      <KioskSignIn csrfField={<CsrfField />} copy={copyOf(requestT)} />
    ) : (
      <div className={glass('mx-4 my-6 block max-w-md space-y-2 p-6 sm:mx-auto')}>
        <h1 className="type-h2">{requestT('title')}</h1>
        <p className="text-sm" data-testid="kiosk-unavailable">
          {session.message ?? requestT('unavailable')}
        </p>
      </div>
    );
  }

  const offered = kioskLanguages(session.data.languages);
  const chosen = kioskLanguageFor(
    offered,
    typeof query['lang'] === 'string' ? query['lang'] : undefined,
  );
  const [t, tRequests] = await Promise.all([
    chosen === undefined
      ? getTranslations('kiosk')
      : getTranslations({ locale: chosen.catalogue, namespace: 'kiosk' }),
    chosen === undefined
      ? getTranslations('guestRequests')
      : getTranslations({ locale: chosen.catalogue, namespace: 'guestRequests' }),
  ]);

  const requestLabels: Record<string, string> = {};
  for (const key of session.data.requestOptions) {
    // A key an operator added that this app has no words for reads its own name (`keyLabel`).
    if (tRequests.has(key)) requestLabels[key] = tRequests(key);
  }

  const floor = session.data.floor;
  const floorLine =
    floor === null
      ? null
      : floor.largestFreeCovers === null
        ? t('floorNone')
        : t('floorFree', { count: floor.tablesFree, covers: floor.largestFreeCovers });

  return (
    <KioskScreen
      // Another language is another screen: nothing typed in one survives into the next.
      key={chosen?.tag ?? 'default'}
      session={session.data}
      locale={chosen?.tag ?? null}
      languages={offered.map((language) => ({
        tag: language.tag,
        name: languageName(language.tag),
        href: kioskHomePath(language.tag),
        current: language.tag === chosen?.tag,
      }))}
      requestOptions={session.data.requestOptions.map((key) => ({
        key,
        label: keyLabel(key, requestLabels),
      }))}
      floorLine={floorLine}
      csrfField={<CsrfField />}
      copy={copyOf(t)}
    />
  );
}
