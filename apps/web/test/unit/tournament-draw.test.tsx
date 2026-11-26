/**
 * TASK-244e · `TRN-9`: a division's draw as a bracket and as pools.
 *
 * - A single-elimination stage is rounds named from the end (Semifinals, then
 *   Final), each in slot order, with the bronze match apart; a side the draw has
 *   filled is the entry's name and seed, a side still to come says where it
 *   comes from (the winner of a match, a seed, a pool place).
 * - A pools stage is one block per pool, lettered, each listing its rounds.
 * - Nothing locked yet is a sentence, not an empty frame; every string is
 *   worded in both languages.
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  TournamentMatchView,
  TournamentPublicEntryView,
  TournamentStageView,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { TournamentDraw } from '@/components/tournaments/tournament-draw';
import { bracketLayout, poolGroups, slotLabel } from '@/lib/tournament-view';

afterEach(cleanup);

const id = (n: number): string => `0193a7c2-5d1e-4b3f-8a9c-${String(n).padStart(12, '0')}`;

const ENTRIES: TournamentPublicEntryView[] = [
  { id: id(1), displayName: 'Ana / Bea', admission: 'confirmed', seed: 1 },
  { id: id(2), displayName: 'Cy / Dee', admission: 'confirmed', seed: 2 },
  { id: id(3), displayName: 'Eli / Fay', admission: 'confirmed', seed: 3 },
  { id: id(4), displayName: 'Gus / Hal', admission: 'confirmed', seed: 4 },
];

function match(
  overrides: Partial<TournamentMatchView> & Pick<TournamentMatchView, 'id'>,
): TournamentMatchView {
  return {
    pool: null,
    round: 1,
    slot: 0,
    entryA: null,
    entryB: null,
    sourceA: { kind: 'seed', seed: 1 },
    sourceB: { kind: 'seed', seed: 2 },
    thirdPlace: false,
    status: 'unassigned',
    winnerEntry: null,
    ...overrides,
  };
}

const BRACKET: TournamentStageView = {
  id: id(100),
  ordinal: 1,
  kind: 'single_elimination',
  status: 'generated',
  matches: [
    // Out of order on purpose: the layout sorts rounds and slots.
    match({
      id: id(103),
      round: 2,
      slot: 0,
      sourceA: { kind: 'winner', round: 1, slot: 0 },
      sourceB: { kind: 'winner', round: 1, slot: 1 },
    }),
    match({
      id: id(102),
      round: 1,
      slot: 1,
      entryA: id(2),
      entryB: id(3),
      sourceA: { kind: 'seed', seed: 2 },
      sourceB: { kind: 'seed', seed: 3 },
    }),
    match({
      id: id(101),
      round: 1,
      slot: 0,
      entryA: id(1),
      entryB: id(4),
      sourceA: { kind: 'seed', seed: 1 },
      sourceB: { kind: 'seed', seed: 4 },
      status: 'final',
      winnerEntry: id(1),
    }),
    match({
      id: id(104),
      round: 2,
      slot: 1,
      thirdPlace: true,
      sourceA: { kind: 'loser', round: 1, slot: 0 },
      sourceB: { kind: 'loser', round: 1, slot: 1 },
    }),
  ],
};

const POOLS: TournamentStageView = {
  id: id(200),
  ordinal: 1,
  kind: 'pools',
  status: 'generated',
  matches: [
    match({ id: id(201), pool: 1, round: 1, entryA: id(2), entryB: id(3) }),
    match({ id: id(202), pool: 0, round: 1, entryA: id(1), entryB: id(4) }),
  ],
};

const KNOCKOUT_AFTER_POOLS: TournamentStageView = {
  id: id(300),
  ordinal: 2,
  kind: 'single_elimination',
  status: 'pending',
  matches: [
    match({
      id: id(301),
      sourceA: { kind: 'pool_place', pool: 0, place: 1 },
      sourceB: { kind: 'pool_place', pool: 1, place: 1 },
    }),
  ],
};

function draw(stages: readonly TournamentStageView[], locale: 'en' | 'es' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      <TournamentDraw divisionName="Open doubles" stages={stages} entries={ENTRIES} />
    </NextIntlClientProvider>,
  );
}

describe('bracketLayout', () => {
  it('orders rounds and slots, names them from the end, and keeps the bronze match apart', () => {
    const layout = bracketLayout(BRACKET);
    expect(layout.rounds.map((round) => [round.round, round.fromEnd])).toEqual([
      [1, 1],
      [2, 0],
    ]);
    expect(layout.rounds[0]?.matches.map((m) => m.slot)).toEqual([0, 1]);
    expect(layout.thirdPlace?.id).toBe(id(104));
  });
});

describe('poolGroups', () => {
  it('groups a pools stage by pool in pool order', () => {
    expect(poolGroups(POOLS).map((group) => group.pool)).toEqual([0, 1]);
  });
});

describe('slotLabel', () => {
  const names = new Map(ENTRIES.map((entry) => [entry.id, entry]));
  it('names an entry the draw has placed, and the source of one still to come', () => {
    expect(slotLabel(id(1), { kind: 'seed', seed: 1 }, names)).toEqual({
      kind: 'entry',
      name: 'Ana / Bea',
      seed: 1,
    });
    expect(slotLabel(null, { kind: 'winner', round: 1, slot: 1 }, names)).toEqual({
      kind: 'winner',
      round: 1,
      match: 2,
    });
    expect(slotLabel(null, { kind: 'pool_place', pool: 2, place: 1 }, names)).toEqual({
      kind: 'pool_place',
      pool: 'C',
      place: 1,
    });
    expect(slotLabel(id(99), { kind: 'seed', seed: 9 }, names)).toEqual({ kind: 'unknown' });
  });
});

describe('<TournamentDraw>', () => {
  it('draws a bracket: rounds named, entries by name, a winner marked, the bronze match apart', () => {
    draw([BRACKET]);
    const bracket = screen.getByRole('region', { name: 'Open doubles bracket' });
    const rounds = within(bracket).getAllByTestId('bracket-round');
    expect(rounds.map((round) => within(round).getByRole('heading').textContent)).toEqual([
      'Semifinals',
      'Final',
    ]);
    const semis = within(rounds[0] as HTMLElement).getAllByTestId('tournament-match');
    expect(semis[0]?.textContent).toContain('Ana / Bea');
    expect(semis[0]?.textContent).toContain('Gus / Hal');
    expect(semis[0]?.textContent).toContain('(won)');
    expect(semis[1]?.textContent).toContain('Cy / Dee');
    const final = within(rounds[1] as HTMLElement).getByTestId('tournament-match');
    expect(final.textContent).toContain('Winner of round 1, match 1');
    expect(final.textContent).toContain('Winner of round 1, match 2');
    expect(within(bracket).getByTestId('bracket-third-place').textContent).toContain(
      'Loser of round 1, match 1',
    );
  });

  it('draws pools lettered, then the knockout fed by pool places', () => {
    draw([KNOCKOUT_AFTER_POOLS, POOLS]);
    const pools = screen.getByRole('region', { name: 'Open doubles pools' });
    expect(
      within(pools)
        .getAllByTestId('tournament-pool')
        .map((pool) => within(pool).getByRole('heading', { level: 4 }).textContent),
    ).toEqual(['Pool A', 'Pool B']);
    const bracket = screen.getByRole('region', { name: 'Open doubles bracket' });
    expect(bracket.textContent).toContain('Pool A, place 1');
    // Stages in ordinal order: the pools come first.
    expect(pools.compareDocumentPosition(bracket) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says the draw is not ready when nothing is locked', () => {
    draw([]);
    expect(screen.getByText('The draw is not ready yet.')).toBeTruthy();
    expect(screen.queryByTestId('tournament-bracket')).toBeNull();
  });

  it('TASK-245a: draws a double elimination as its brackets, naming a side by its bracket', () => {
    const DOUBLE: TournamentStageView = {
      id: id(400),
      ordinal: 1,
      kind: 'double_elimination',
      status: 'generated',
      matches: [
        match({ id: id(401), bracket: 'winners', round: 1, slot: 0, entryA: id(1), entryB: id(4) }),
        match({ id: id(402), bracket: 'winners', round: 1, slot: 1, entryA: id(2), entryB: id(3) }),
        match({
          id: id(403),
          bracket: 'winners',
          round: 2,
          sourceA: { kind: 'winner', bracket: 'winners', round: 1, slot: 0 },
          sourceB: { kind: 'winner', bracket: 'winners', round: 1, slot: 1 },
        }),
        match({
          id: id(404),
          bracket: 'losers',
          round: 1,
          sourceA: { kind: 'loser', bracket: 'winners', round: 1, slot: 0 },
          sourceB: { kind: 'loser', bracket: 'winners', round: 1, slot: 1 },
        }),
        match({
          id: id(405),
          bracket: 'grand_final',
          round: 1,
          sourceA: { kind: 'winner', bracket: 'winners', round: 2, slot: 0 },
          sourceB: { kind: 'winner', bracket: 'losers', round: 2, slot: 0 },
        }),
        match({
          id: id(406),
          bracket: 'grand_final',
          round: 2,
          status: 'void',
          sourceA: { kind: 'winner', bracket: 'grand_final', round: 1, slot: 0 },
          sourceB: { kind: 'loser', bracket: 'grand_final', round: 1, slot: 0 },
        }),
      ],
    };
    draw([DOUBLE]);
    const sections = screen.getAllByTestId('elimination-bracket');
    expect(sections.map((section) => section.dataset['bracket'])).toEqual([
      'winners',
      'losers',
      'grand_final',
    ]);
    expect(
      sections.map((section) => within(section).getByRole('heading', { level: 3 }).textContent),
    ).toEqual(['Winners’ bracket', 'Losers’ bracket', 'Grand final']);
    const finals = within(sections[2] as HTMLElement).getAllByRole('heading', { level: 4 });
    expect(finals.map((heading) => heading.textContent)).toEqual([
      'Grand final',
      'Grand final reset',
    ]);
    expect(sections[1]?.textContent).toContain('Loser of winners’ round 1, match 1');
    expect(sections[2]?.textContent).toContain('Winner of losers’ round 2, match 1');
    expect(sections[2]?.textContent).toContain('Void');
  });

  it('is worded in Spanish', () => {
    draw([BRACKET], 'es');
    expect(screen.getByRole('region', { name: 'Cuadro de Open doubles' })).toBeTruthy();
    expect(screen.getByText('Semifinales')).toBeTruthy();
    expect(screen.getAllByText('Ganador de la ronda 1, partido 1').length).toBeGreaterThan(0);
  });
});
