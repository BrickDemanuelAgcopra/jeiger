/**
 * A member's JEIGER ratings on their profile (TASK-248d, `TRN-12`, PRD §12
 * q1453): one line per sport, the rating with a ±2·RD range (about 95 %), the
 * matches it counts, and a sentence that says what it is — JEIGER's own, not a
 * DUPR, UTR or USATT rating. Nothing is drawn when there is no rating to show
 * (the switch off, a block, none yet), so the profile simply has no section.
 */

import { getTranslations } from 'next-intl/server';
import type { TournamentRatingsResponse } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';

export async function JeigerRating({
  ratings,
}: {
  readonly ratings: TournamentRatingsResponse | null;
}): Promise<React.JSX.Element | null> {
  if (ratings === null || ratings.ratings.length === 0) return null;
  const [t, tSport] = await Promise.all([
    getTranslations('profile.public.jeigerRating'),
    getTranslations('tournaments.sport'),
  ]);
  return (
    <section
      aria-labelledby="jeiger-rating-title"
      className={glassPanel('flex flex-col gap-3 p-6')}
      data-slot="jeiger-rating"
    >
      <h2 id="jeiger-rating-title" className="type-h3">
        {t('title')}
      </h2>
      <dl className="flex flex-col gap-1">
        {ratings.ratings.map((rating) => (
          <div key={rating.sport} className="flex flex-wrap items-baseline gap-x-3">
            <dt className="type-label text-foreground">{tSport(rating.sport)}</dt>
            <dd className="type-body-sm text-foreground">
              {t('value', { rating: rating.rating, spread: rating.rd * 2 })}
              <span className="text-foreground-subtle">
                {' '}
                · {t('matches', { count: rating.matches })}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="type-caption text-foreground-subtle">{t('note')}</p>
    </section>
  );
}
