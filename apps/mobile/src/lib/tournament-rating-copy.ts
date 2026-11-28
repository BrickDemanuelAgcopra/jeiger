/**
 * What the phone says about a JEIGER rating, in English and Spanish (TASK-248d,
 * `TRN-12`, PRD §12 q1453) — the words of the web's
 * `profile.public.jeigerRating`, by the device's language like every
 * tournament screen (`tournamentLanguage`). The sport names are the tournament
 * screens' own.
 */

import type { TournamentRatingView } from '@jeiger/contracts';

import {
  fill,
  tournamentCopy,
  tournamentLanguage,
  type TournamentLanguage,
} from './tournament-copy';

interface RatingCopy {
  readonly title: string;
  readonly note: string;
  readonly value: string;
  readonly matchOne: string;
  readonly matchMany: string;
}

export const TOURNAMENT_RATING_COPY: Readonly<Record<TournamentLanguage, RatingCopy>> = {
  en: {
    title: 'JEIGER rating',
    note: 'JEIGER’s own rating, worked out from matches played in tournaments on JEIGER. It is not a DUPR, UTR or USATT rating.',
    value: '{rating} ± {spread}',
    matchOne: '{count} match',
    matchMany: '{count} matches',
  },
  es: {
    title: 'Rating JEIGER',
    note: 'El rating propio de JEIGER, calculado con los partidos jugados en torneos de JEIGER. No es un rating de DUPR, UTR ni USATT.',
    value: '{rating} ± {spread}',
    matchOne: '{count} partido',
    matchMany: '{count} partidos',
  },
};

/** One sport's line: "Pickleball · 1523 ± 176 · 7 matches" (the range is ±2·RD). */
export function ratingLine(rating: TournamentRatingView, locale?: string): string {
  const copy = TOURNAMENT_RATING_COPY[tournamentLanguage(locale)];
  const sport = tournamentCopy(locale).sport[rating.sport];
  const value = fill(copy.value, { rating: rating.rating, spread: rating.rd * 2 });
  const matches = fill(rating.matches === 1 ? copy.matchOne : copy.matchMany, {
    count: rating.matches,
  });
  return `${sport} · ${value} · ${matches}`;
}

export function ratingCopy(locale?: string): RatingCopy {
  return TOURNAMENT_RATING_COPY[tournamentLanguage(locale)];
}
