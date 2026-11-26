/**
 * `/tournaments/circuits/:circuitId` — a season circuit's public page (TASK-248
 * · `TRN-3`; PRD §12 q1400, q1401): its stops in the order they are played,
 * whether each is scored yet, its points schedule (the circuit's own data) and
 * the points table the API computes on read. Nothing is ranked here, and the
 * table names players by display name only.
 *
 * A circuit that does not exist, or circuits switched off for the visitor, is
 * the not-found page.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { tournamentCircuit } from '@/lib/server/tournaments';
import { tournamentHref } from '@/lib/tournament-view';

interface PageProps {
  readonly params: Promise<{ circuitId: string }>;
}

const CELL = 'py-1 pr-2';

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { circuitId } = await params;
  const circuit = await tournamentCircuit(circuitId).catch(() => null);
  return circuit === null ? {} : { title: circuit.name };
}

export default async function CircuitPage({ params }: PageProps): Promise<React.JSX.Element> {
  const { circuitId } = await params;
  const circuit = await tournamentCircuit(circuitId);
  if (circuit === null) notFound();
  const t = await getTranslations('tournaments.circuit');
  const stopNames = new Map(
    circuit.stops.map((stop) => [
      stop.id,
      t('stop', { tournament: stop.tournamentTitle, division: stop.divisionName }),
    ]),
  );

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-2">
        <p className="type-label text-foreground-muted">{t('title')}</p>
        <h1 className="type-h1 text-pretty">{circuit.name}</h1>
        {circuit.description === null ? null : (
          <p className="text-sm text-foreground-muted">{circuit.description}</p>
        )}
        <p className="text-sm text-foreground-muted" data-testid="circuit-schedule">
          {t('schedule', {
            places: circuit.points.places.join(', '),
            participation: circuit.points.participation,
          })}{' '}
          {circuit.points.bestOf === null ? null : t('bestOf', { count: circuit.points.bestOf })}
        </p>
        {circuit.venueLeagueId === null ? null : (
          <p className="text-sm text-foreground-muted">{t('league')}</p>
        )}
      </header>

      <section className={glassPanel('flex flex-col gap-3 p-4')} aria-labelledby="circuit-stops">
        <h2 id="circuit-stops" className="type-label">
          {t('stops')}
        </h2>
        <ol className="flex flex-col gap-2">
          {circuit.stops.map((stop) => (
            <li key={stop.id} className="flex flex-wrap items-center gap-2 text-sm">
              <Link href={tournamentHref(stop.tournamentId) as Route}>
                {stopNames.get(stop.id)}
              </Link>
              <Badge tone={stop.scored ? 'success' : 'neutral'}>
                {stop.scored ? t('scored') : t('unscored')}
              </Badge>
            </li>
          ))}
        </ol>
      </section>

      <section className={glassPanel('flex flex-col gap-3 p-4')} aria-labelledby="circuit-table">
        <h2 id="circuit-table" className="type-label">
          {t('table')}
        </h2>
        {circuit.table.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[24rem] text-left text-sm" data-testid="circuit-table">
              <caption className="sr-only">{t('caption', { name: circuit.name })}</caption>
              <thead>
                <tr>
                  <th scope="col" className={CELL}>
                    {t('rank')}
                  </th>
                  <th scope="col" className={CELL}>
                    {t('player')}
                  </th>
                  <th scope="col" className={CELL}>
                    {t('points')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {circuit.table.map((row, index) => (
                  <tr key={`${row.displayName}-${String(index)}`}>
                    <td className={CELL}>{row.rank}</td>
                    <td className={CELL}>{row.displayName}</td>
                    <td className={CELL}>{row.points}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
