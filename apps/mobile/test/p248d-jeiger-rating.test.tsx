/**
 * The JEIGER rating on the phone, TASK-248d (`TRN-12`, PRD §12 q1453): a line
 * per sport with the ±2·RD range and the matches counted, labelled as JEIGER's
 * own rating and not DUPR, UTR or USATT, in English and Spanish word for word
 * with the web's `profile.public.jeigerRating`; nothing drawn without a rating.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { TournamentRatingsResponse } from '@jeiger/contracts';

import { JeigerRating } from '@/components/tournaments/JeigerRating';
import { TOURNAMENT_RATING_COPY, ratingLine } from '@/lib/tournament-rating-copy';

const RATINGS: TournamentRatingsResponse = {
  userId: '0193a7c2-5d1e-4b3f-8a9c-000000248d01',
  ratings: [
    { sport: 'pickleball', rating: 1523, rd: 88, matches: 7, ratedAt: '2026-11-28T00:00:00.000Z' },
    {
      sport: 'table_tennis',
      rating: 1402,
      rd: 120,
      matches: 1,
      ratedAt: '2026-11-28T00:00:00.000Z',
    },
  ],
};

describe('the JEIGER rating (q1453)', () => {
  it('draws a line per sport and says whose rating it is', async () => {
    await render(
      <ThemeProvider>
        <JeigerRating ratings={RATINGS} />
      </ThemeProvider>,
    );
    expect(screen.getByText('JEIGER rating')).toBeTruthy();
    expect(screen.getByTestId('jeiger-rating-pickleball')).toHaveTextContent(
      'Pickleball · 1523 ± 176 · 7 matches',
    );
    expect(screen.getByTestId('jeiger-rating-table_tennis')).toHaveTextContent(
      'Table tennis · 1402 ± 240 · 1 match',
    );
    expect(screen.getByText(/not a DUPR, UTR or USATT rating/)).toBeTruthy();
  });

  it('draws nothing without a rating', async () => {
    await render(
      <ThemeProvider>
        <JeigerRating ratings={{ userId: RATINGS.userId, ratings: [] }} />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId('jeiger-rating')).toBeNull();
  });

  it('speaks Spanish on a Spanish device', () => {
    const [first] = RATINGS.ratings;
    if (first === undefined) throw new Error('a rating');
    expect(ratingLine(first, 'es-MX')).toBe('Pickleball · 1523 ± 176 · 7 partidos');
  });

  it('says the web’s words', () => {
    for (const language of ['en', 'es'] as const) {
      const web = JSON.parse(
        readFileSync(join(__dirname, `../../web/messages/${language}.json`), 'utf8'),
      ) as { profile: { public: { jeigerRating: { title: string; note: string } } } };
      expect(TOURNAMENT_RATING_COPY[language].title).toBe(web.profile.public.jeigerRating.title);
      expect(TOURNAMENT_RATING_COPY[language].note).toBe(web.profile.public.jeigerRating.note);
    }
  });
});
