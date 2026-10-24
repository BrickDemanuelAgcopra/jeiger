'use client';

/**
 * What the kiosk shows a party it just added (P97c · `RST-2`; feature map §22
 * row 4: "AI wait, queue position, SMS alert, sync with host").
 *
 * ## Public, so a place and a wait and nothing else
 *
 * `KioskPartyStatus` carries no name and no number: the screen faces the
 * room. The wait is the one quoted at joining — the kiosk's public read never
 * asks the model again (ADR-131).
 *
 * ## It polls while the party is in line, and then gives the screen back
 *
 * The line changes when a host acts (PRD §12 q540), so `router.refresh()`
 * re-runs the server read every {@link POLL_MS}, the consumer page's cadence,
 * and "your table is ready" is the one change announced (`role="status"`).
 * The screen is the tablet's, not the party's: it returns itself to the start
 * after {@link RETURN_AFTER_MS}, or at once on "Done", in the kiosk's own first
 * language for whoever is next. Both numbers are presentation — how often a
 * screen redraws and how long it lingers — not product rules.
 */

import { useEffect } from 'react';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { isActiveWaitlistStatus, type KioskPartyStatus } from '@jeiger/contracts';
import { buttonVariants } from '@jeiger/ui';

/** How often the place in line is re-read — the consumer page's cadence. */
const POLL_MS = 20_000;
/** How long the screen stays on one party before it is the next guest's. */
const RETURN_AFTER_MS = 90_000;

export interface KioskPartyCopy {
  readonly waiting: string;
  readonly ready: string;
  readonly readyBody: string;
  readonly position: string;
  readonly wait: string;
  readonly sms: string | null;
  readonly gone: string;
  readonly done: string;
}

export function KioskPartyScreen({
  party,
  homeHref,
  copy,
}: {
  readonly party: KioskPartyStatus;
  /** The kiosk's front screen, in its own first language. */
  readonly homeHref: string;
  readonly copy: KioskPartyCopy;
}): React.JSX.Element {
  const router = useRouter();
  const active = isActiveWaitlistStatus(party.status);

  useEffect(() => {
    if (!active) return undefined;
    const tick = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(tick);
  }, [active, router]);

  useEffect(() => {
    const back = setTimeout(() => router.replace(homeHref as Route), RETURN_AFTER_MS);
    return () => clearTimeout(back);
  }, [homeHref, router]);

  return (
    <div className="space-y-6" data-testid="kiosk-party" data-status={party.status}>
      {!active ? (
        <p className="type-h2" data-testid="kiosk-party-gone">
          {copy.gone}
        </p>
      ) : party.tableReady ? (
        <output className="block space-y-2">
          <p className="type-h1" data-testid="kiosk-party-ready">
            {copy.ready}
          </p>
          <p className="text-lg">{copy.readyBody}</p>
        </output>
      ) : (
        <div className="space-y-2">
          <p className="type-h1" data-testid="kiosk-party-waiting">
            {copy.waiting}
          </p>
          <p className="text-lg">
            {party.position === null ? null : (
              <span data-testid="kiosk-party-position">
                {copy.position} {party.position}
              </span>
            )}
            {party.quotedWaitMinutes === null ? null : (
              <>
                {party.position === null ? '' : ' · '}
                <span data-testid="kiosk-party-wait">
                  {copy.wait} {party.quotedWaitMinutes}
                </span>
              </>
            )}
          </p>
        </div>
      )}

      {copy.sms === null ? null : (
        <p className="text-lg" data-testid="kiosk-party-sms">
          {copy.sms}
        </p>
      )}

      <a
        href={homeHref}
        className={buttonVariants({ variant: 'secondary', size: 'xl' })}
        data-testid="kiosk-party-done"
      >
        {copy.done}
      </a>
    </div>
  );
}
