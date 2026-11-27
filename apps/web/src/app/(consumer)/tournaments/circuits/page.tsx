/**
 * `/tournaments/circuits` — the organizer's season circuits (TASK-248a ·
 * `TRN-3`; PRD §12 q1400, q1423): their circuits (`GET /me/tournament-circuits`,
 * newest first) with a link to each one's console and public page, and the form
 * that makes a new one (`POST /tournament-circuits`, `@Requires('tournament.create')`
 * and `tournaments_circuits`, both judged by the API — a refusal is worded in
 * place). Signed out is the sign-in page.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CircuitForm } from '@/components/tournaments/circuit-console';
import { glassPanel } from '@/lib/glass';
import { csrfToken } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { myTournamentCircuits } from '@/lib/server/tournaments';
import { CIRCUITS_PATH, circuitHref, circuitManageHref } from '@/lib/tournament-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tournaments.circuitConsole');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function CircuitsPage(): Promise<React.JSX.Element> {
  if ((await accessToken()) === undefined) {
    redirect(`/login?next=${encodeURIComponent(CIRCUITS_PATH)}` as Route);
  }
  const [t, csrf, circuits] = await Promise.all([
    getTranslations('tournaments.circuitConsole'),
    csrfToken(),
    myTournamentCircuits(),
  ]);
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('intro')}</p>
      </header>
      <section
        aria-labelledby="my-circuits"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
        data-testid="my-circuits"
      >
        <h2 id="my-circuits" className="sr-only">
          {t('title')}
        </h2>
        {!circuits.ok ? (
          <p className="text-sm text-foreground-muted">{t('unreadable')}</p>
        ) : circuits.items.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('none')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {circuits.items.map((circuit) => (
              <li key={circuit.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <Link href={circuitManageHref(circuit.id) as Route} prefetch={false}>
                  {t('manage', { name: circuit.name })}
                </Link>
                <span className="text-foreground-muted">
                  {t('stops', { count: circuit.stops })}
                </span>
                <Link href={circuitHref(circuit.id) as Route} prefetch={false}>
                  {t('view')}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section
        aria-labelledby="new-circuit"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="new-circuit" className="type-h3">
          {t('new')}
        </h2>
        <CircuitForm csrf={csrf} />
      </section>
    </div>
  );
}
