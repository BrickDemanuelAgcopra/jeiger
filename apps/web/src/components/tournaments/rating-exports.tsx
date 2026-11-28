/**
 * The organizer's rating-body files (TASK-248d, `TRN-12`, PRD §12 q1451,
 * q1452): DUPR's match-import CSV for a pickleball tournament, USATT's Results
 * Template rows for a table tennis one, downloaded through
 * `/api/tournaments/:id/exports/:format`. Drawn only for those two sports, a
 * tournament past its draft, and with `tournament_rating_exports` on for the
 * viewer; the API decides again (organizer or director, the flag, the sport).
 * The sentence says what is in the file and that nothing is sent anywhere.
 */

import { getTranslations } from 'next-intl/server';
import type { TournamentSport } from '@jeiger/contracts';
import { buttonVariants } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { myFlagsOf } from '@/lib/server/flags';

const FORMAT_OF: Partial<Record<TournamentSport, 'dupr' | 'usatt'>> = {
  pickleball: 'dupr',
  table_tennis: 'usatt',
};

export async function RatingExports({
  tournamentId,
  sport,
  draft,
}: {
  readonly tournamentId: string;
  readonly sport: TournamentSport;
  readonly draft: boolean;
}): Promise<React.JSX.Element | null> {
  const format = FORMAT_OF[sport];
  if (format === undefined || draft) return null;
  const flags = await myFlagsOf(['tournaments', 'tournament_rating_exports']);
  if (!flags.tournaments || !flags.tournament_rating_exports) return null;
  const t = await getTranslations('tournaments.manage.ratingExports');
  return (
    <section
      aria-labelledby="rating-exports-heading"
      className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      data-slot="rating-exports"
    >
      <h2 id="rating-exports-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="text-sm text-foreground-muted">{t(`${format}.about`)}</p>
      <p className="text-sm text-foreground-muted">{t('rules')}</p>
      <div>
        <a
          className={buttonVariants({ variant: 'secondary' })}
          href={`/api/tournaments/${encodeURIComponent(tournamentId)}/exports/${format}`}
          download
        >
          {t(`${format}.download`)}
        </a>
      </div>
    </section>
  );
}
