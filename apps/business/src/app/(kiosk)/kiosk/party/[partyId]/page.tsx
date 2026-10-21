/**
 * A party the kiosk just added (P97c · `RST-2`; feature map §22 row 4 "queue
 * position", "SMS alert", "sync with host"), over `GET /kiosk/waitlist/:partyId`.
 *
 * Under `/kiosk`, so the device cookie reaches it and the proxy treats it as
 * public (a device, not a person). A party another kiosk took, or none at all,
 * is the API's 404 and reads as the screen's own sentence — never a name, a
 * number or `notFound()` on a tablet facing the room. A tablet with no token
 * is sent back to the kiosk's front screen, which asks for one.
 *
 * `?lang=` is checked against this kiosk's own languages (a closed list) and
 * `?sms=` against `on`/`off`; anything else is ignored.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { buttonVariants } from '@jeiger/ui';

import { glass } from '@/components/glass';
import { KioskPartyScreen } from '@/components/reservations/kiosk-party-screen';
import { kioskLanguageFor, kioskLanguages } from '@/lib/kiosk-languages';
import { KIOSK_PATH, kioskHomePath } from '@/lib/routes';
import { kioskParty, kioskSession, kioskToken } from '@/lib/server/kiosk';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('kiosk');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function KioskPartyPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ partyId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ partyId }, query] = await Promise.all([params, searchParams]);

  const token = await kioskToken();
  if (token === undefined) redirect(KIOSK_PATH as Route);

  const [session, party] = await Promise.all([kioskSession(token), kioskParty(token, partyId)]);
  if (!session.ok && session.reason === 'signed_out') redirect(KIOSK_PATH as Route);

  const offered = session.ok ? kioskLanguages(session.data.languages) : [];
  const chosen = kioskLanguageFor(
    offered,
    typeof query['lang'] === 'string' ? query['lang'] : undefined,
  );
  const t =
    chosen === undefined
      ? await getTranslations('kiosk')
      : await getTranslations({ locale: chosen.catalogue, namespace: 'kiosk' });

  const sms = query['sms'] === 'on' ? t('smsOn') : query['sms'] === 'off' ? t('smsOff') : null;
  // The next guest starts in the kiosk's own first language, not this party's.
  const homeHref = kioskHomePath();

  return (
    <div className={glass('mx-4 my-6 block max-w-2xl space-y-6 p-6 sm:mx-auto')} lang={chosen?.tag}>
      {session.ok ? (
        <h1 className="type-h2" data-testid="kiosk-business">
          {session.data.businessName}
        </h1>
      ) : null}
      {party.ok ? (
        <KioskPartyScreen
          party={party.data}
          homeHref={homeHref}
          copy={{
            waiting: t('partyWaiting'),
            ready: t('partyReady'),
            readyBody: t('partyReadyBody'),
            position: t('position'),
            wait: t('wait'),
            sms,
            gone: t('partyGone'),
            done: t('done'),
          }}
        />
      ) : (
        <div className="space-y-4">
          <p className="text-lg" data-testid="kiosk-party-unavailable">
            {t('partyUnavailable')}
          </p>
          <a
            href={homeHref}
            className={buttonVariants({ variant: 'secondary', size: 'xl' })}
            data-testid="kiosk-party-done"
          >
            {t('done')}
          </a>
        </div>
      )}
    </div>
  );
}
