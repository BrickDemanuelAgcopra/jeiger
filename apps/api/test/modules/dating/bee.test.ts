/**
 * Bee's pieces that need no database (P105b · `DATE-7`; ADR-161): who the
 * pilot gate asks and how, what the model is shown, and how one person reads
 * a proposal. The cohort gating against the real flags and experiments is
 * `test/integration/bee.integration.test.ts`.
 */

import type { ExperimentSurface, FlagContext } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { BeePilotGate } from '../../../src/modules/dating/bee/bee-pilot.gate.js';
import { renderAnswers, toProposalView } from '../../../src/modules/dating/bee/bee.service.js';
import type { BeeProposalRow, BeeQuestionRow } from '../../../src/modules/dating/bee/bee.store.js';
import { withoutCohortMember } from '../../../src/modules/flags/flags.service.js';

const ANA = '00000000-0000-4000-8000-00000000000a';
const BO = '00000000-0000-4000-8000-00000000000b';

class FakeExperiments {
  readonly exposed: FlagContext[] = [];
  readonly asked: FlagContext[] = [];
  arm: (context: FlagContext) => string | null = () => 'bee';
  throws = false;

  async expose(_surface: ExperimentSurface, context: FlagContext): Promise<string | null> {
    if (this.throws) throw new Error('down');
    this.exposed.push(context);
    return this.arm(context);
  }

  async assignmentFor(_surface: ExperimentSurface, context: FlagContext): Promise<string | null> {
    if (this.throws) throw new Error('down');
    this.asked.push(context);
    return this.arm(context);
  }
}

const actor = { userId: ANA, entitlement: { userId: ANA, country: 'GB' } };

describe('BeePilotGate', () => {
  it('exposes the person acting, in the request’s own context, and admits only the bee arm', async () => {
    const experiments = new FakeExperiments();
    const gate = new BeePilotGate(experiments as never);
    expect(await gate.admits(actor)).toBe(true);
    expect(experiments.exposed).toEqual([{ userId: ANA, country: 'GB' }]);

    experiments.arm = () => 'swipe';
    expect(await gate.admits(actor)).toBe(false);
    experiments.arm = () => null;
    expect(await gate.admits(actor)).toBe(false);
  });

  it('asks about somebody else without exposing them, placed by their profile; no country is out', async () => {
    const experiments = new FakeExperiments();
    const gate = new BeePilotGate(experiments as never);
    const admitted = await gate.admittedAmong([
      { userId: ANA, country: 'GB' },
      { userId: BO, country: null },
    ]);
    expect([...admitted]).toEqual([ANA]);
    expect(experiments.exposed).toEqual([]);
    expect(experiments.asked).toEqual([{ userId: ANA, country: 'GB' }]);
  });

  it('answers “not in the pilot” when the experiments cannot answer', async () => {
    const experiments = new FakeExperiments();
    experiments.throws = true;
    const gate = new BeePilotGate(experiments as never);
    expect(await gate.admits(actor)).toBe(false);
    expect(await gate.admittedAmong([{ userId: BO, country: 'GB' }])).toEqual(new Set());
  });
});

const question = (overrides: Partial<BeeQuestionRow>): BeeQuestionRow => ({
  key: 'weekend',
  kind: 'single',
  prompt: { en: 'Ideal weekend?', es: '¿Fin de semana ideal?' },
  options: [
    { key: 'outdoors', labels: { en: 'Outdoors', es: 'Al aire libre' } },
    { key: 'city', labels: { en: 'In the city' } },
  ],
  required: true,
  position: 1,
  state: 'live',
  publishedAt: new Date(),
  retiredAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

describe('what the model is shown', () => {
  it('is catalogue labels in the default language, falling back to English', () => {
    const live = [
      question({}),
      question({ key: 'energy', kind: 'scale', prompt: { en: 'Energy?' }, options: [] }),
      question({ key: 'unanswered' }),
    ];
    const text = renderAnswers(
      live,
      new Map<string, string[] | number>([
        ['weekend', ['outdoors', 'city']],
        ['energy', 4],
        ['retired_question', ['x']],
      ]),
      'es',
    );
    expect(text).toBe('- ¿Fin de semana ideal?: Al aire libre, In the city\n- Energy?: 4 of 5');
  });
});

describe('a proposal as one person reads it', () => {
  const row: BeeProposalRow = {
    id: '00000000-0000-4000-8000-0000000000ff',
    userA: ANA,
    userB: BO,
    proposedFor: ANA,
    day: '2026-10-03',
    decisionA: 'pending',
    decisionB: 'accepted',
    status: 'open',
    rankedBy: 'model',
    reason: 'You both like the outdoors.',
    matchId: null,
    expiresAt: new Date('2026-10-06T12:00:00Z'),
    createdAt: new Date('2026-10-03T12:00:00Z'),
    updatedAt: new Date('2026-10-03T12:00:00Z'),
  };

  it('names the other person and only my own answer', () => {
    const view = toProposalView(row, ANA, new Date('2026-10-03T13:00:00Z'));
    expect(view).toMatchObject({ counterpartId: BO, myDecision: 'pending', status: 'open' });
    expect(JSON.stringify(view)).not.toContain('accepted');
    expect(toProposalView(row, BO, new Date('2026-10-03T13:00:00Z')).myDecision).toBe('accepted');
  });

  it('reads expired once its time has passed', () => {
    expect(toProposalView(row, ANA, new Date('2026-10-07T00:00:00Z')).status).toBe('expired');
  });
});

describe('taking somebody out of a cohort (AUTH-6)', () => {
  it('removes the id, and the list itself when it empties', () => {
    const record = {
      state: 'beta' as const,
      rolloutPct: 0,
      targeting: { cohort: [ANA, BO], countries: ['GB'] },
    };
    expect(withoutCohortMember(record, ANA).targeting).toEqual({ cohort: [BO], countries: ['GB'] });
    expect(withoutCohortMember(withoutCohortMember(record, ANA), BO).targeting).toEqual({
      countries: ['GB'],
    });
  });
});
