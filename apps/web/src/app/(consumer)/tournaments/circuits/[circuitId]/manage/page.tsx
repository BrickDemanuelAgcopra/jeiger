/**
 * `/tournaments/circuits/:circuitId/manage` — one circuit's console (TASK-248a ·
 * `TRN-3`; PRD §12 q1400, q1401, q1423): edit its name, points schedule and
 * venue league (`PUT /tournament-circuits/:id`), and link or unlink its stops
 * (`POST …/stops`, `DELETE …/stops/:stopId`) — a division of one of the
 * organizer's own tournaments that is not cancelled, offered from
 * `GET /me/tournaments`.
 *
 * TASK-248c (q1426, q1429): when the circuit names a venue league, each stop
 * names the league week it is played in, and shows that week's courts and
 * window from `GET …/stops/:stopId/league-week` in its tournament's time zone.
 *
 * The circuit is read from the public route (the only read of one circuit) and
 * is the organizer's when `GET /me/tournament-circuits` lists it; anybody else
 * is told so and offered no form — the API refuses their writes anyway.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import {
  CircuitForm,
  CircuitStops,
  type StopChoice,
} from '@/components/tournaments/circuit-console';
import { glassPanel } from '@/lib/glass';
import { csrfToken } from '@/lib/server/csrf';
import {
  circuitStopLeagueWeek,
  myOrganizedTournaments,
  myTournamentCircuits,
  tournamentCircuit,
} from '@/lib/server/tournaments';
import { CIRCUITS_PATH, circuitHref } from '@/lib/tournament-view';

interface PageProps {
  readonly params: Promise<{ circuitId: string }>;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tournaments.circuitConsole');
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** Tournaments whose divisions a circuit may still link (the API refuses the rest). */
const CLOSED = new Set(['cancelled', 'archived']);

export default async function ManageCircuitPage({ params }: PageProps): Promise<React.JSX.Element> {
  const { circuitId } = await params;
  const [t, csrf, circuit, mine, organized] = await Promise.all([
    getTranslations('tournaments.circuitConsole'),
    csrfToken(),
    tournamentCircuit(circuitId),
    myTournamentCircuits(),
    myOrganizedTournaments(),
  ]);
  if (circuit === null) notFound();
  const yours = mine.items.some((item) => item.id === circuit.id);
  // TASK-248c: each stop's week, read only for the organizer of a circuit in a league.
  const weekReads =
    yours && circuit.venueLeagueId !== null
      ? await Promise.all(
          circuit.stops.map(
            async (stop) => [stop.id, await circuitStopLeagueWeek(circuit.id, stop.id)] as const,
          ),
        )
      : [];
  const weeks = Object.fromEntries(weekReads);
  const timezones = Object.fromEntries(
    organized.items.map((tournament) => [tournament.id, tournament.timezone] as const),
  );
  const linked = new Set(circuit.stops.map((stop) => stop.divisionId));
  const choices: StopChoice[] = organized.items
    .filter((tournament) => !CLOSED.has(tournament.status))
    .flatMap((tournament) =>
      tournament.divisions
        .filter((division) => division.status !== 'cancelled' && !linked.has(division.id))
        .map((division) => ({
          value: `${tournament.id}:${division.id}`,
          label: t('stop', { tournament: tournament.title, division: division.name }),
        })),
    );

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-2">
        <p className="type-label text-foreground-muted">
          <Link href={CIRCUITS_PATH as Route} prefetch={false}>
            {t('title')}
          </Link>
        </p>
        <h1 className="type-h1 text-pretty">{circuit.name}</h1>
        <p className="text-sm">
          <Link href={circuitHref(circuit.id) as Route} prefetch={false}>
            {t('view')}
          </Link>
        </p>
      </header>
      {yours ? (
        <>
          <section
            aria-labelledby="circuit-settings"
            className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
          >
            <h2 id="circuit-settings" className="type-h3">
              {t('save')}
            </h2>
            <CircuitForm key={circuit.id} csrf={csrf} circuit={circuit} />
          </section>
          <section
            aria-labelledby="circuit-stops-heading"
            className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
          >
            <h2 id="circuit-stops-heading" className="type-h3">
              {t('stopsHeading')}
            </h2>
            <CircuitStops
              csrf={csrf}
              circuit={circuit}
              choices={choices}
              weeks={weeks}
              timezones={timezones}
            />
          </section>
        </>
      ) : (
        <p className={glassPanel('block p-5 text-sm text-foreground-muted')}>{t('notYours')}</p>
      )}
    </div>
  );
}
