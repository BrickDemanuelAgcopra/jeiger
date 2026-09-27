/**
 * P84c · the RPS trash-talk bot (`RPS-8`, `AI-1`), against this task's
 * acceptance line: **a mocked-provider test and a quota test per feature, and
 * the kill switch disables all.**
 *
 * The provider is mocked through the **real** `AiService`, the P84a rule, and
 * the quota claim here is P84b's rather than the personal family's: §29 sells
 * no tier of a joke and this runs in `api-worker` with no account, so the
 * prompt carries **no** feature key and `can()` is never asked. What bounds the
 * spend instead is the flag, the prompt's own daily limit, and the fact that a
 * cycle resolves once.
 *
 * The claim with the most riding on it is the **grounding**. A line generated
 * from somebody's name and broadcast to the other player would be exactly the
 * unmoderated channel PRD §12 q340 refuses, so the tests read
 * `provider.lastPrompt` directly rather than trusting the template.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { RpsBanterService } from '../../../src/modules/game/banter/rps-banter.service.js';
import {
  FakeAiProvider,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from '../ai/support/ai-fakes.js';
import { FakeConfigStore } from '../business/support/fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

const GAME = '11111111-6060-4060-8060-606060606060';
const CHALLENGER = 'aaaaaaaa-6060-4060-8060-606060606060';
const CHALLENGEE = 'bbbbbbbb-6060-4060-8060-606060606060';
const EVENT = 'cccccccc-6060-4060-8060-606060606060';
const NOW = new Date('2026-09-20T12:00:00.000Z');

const ANSWER = JSON.stringify({ line: 'Rock, meet paper. That is one apiece.' });

function banterPrompt(overrides: Record<string, unknown> = {}) {
  return promptRow({
    key: 'rps.trash_talk',
    // No feature key: this runs for nobody, in a worker, with no account. See
    // the header and q592.
    featureKey: null,
    template:
      'Cycle {{cycleNo}} of best-of-{{bestOf}}: challenger played {{challengerPick}}, ' +
      'challengee played {{challengeePick}}; it ended {{outcome}} and {{winnerSeat}} won. ' +
      'Score {{challengerScore}}–{{challengeeScore}}. At most {{maxLength}} characters.',
    ...overrides,
  } as never);
}

class FakeFlags {
  on = true;
  readonly asked: string[] = [];
  async isOn(key: string): Promise<boolean> {
    this.asked.push(key);
    return this.on;
  }
}

/** `RpsGameStore`, with the one conditional update modelled as it behaves. */
class FakeGameStore {
  /**
   * Two decided cycles: the challenger took the first, the challengee the
   * second. So the score **after cycle 2** is 1–1, which is what the line this
   * suite asks for is about.
   */
  rows: (Record<string, unknown> | null)[] = [
    {
      gameId: GAME,
      cycleNo: 1,
      result: { kind: 'played', reason: 'played', winner: 'challenger' },
      resolvedAt: NOW,
      banter: null,
      p1Reveal: 'paper',
      p2Reveal: 'rock',
    },
    {
      gameId: GAME,
      cycleNo: 2,
      result: { kind: 'played', reason: 'played', winner: 'challengee' },
      resolvedAt: NOW,
      banter: null,
      p1Reveal: 'rock',
      p2Reveal: 'paper',
    },
  ];

  get cycleRow(): Record<string, unknown> | null {
    return this.rows.find((row) => row?.['cycleNo'] === 2) ?? null;
  }

  game: Record<string, unknown> | null = {
    id: GAME,
    eventId: EVENT,
    challengerId: CHALLENGER,
    challengeeId: CHALLENGEE,
    bestOf: 3,
    // The score **now**, which is not the score after cycle 2 once a third has
    // resolved. Nothing may read this — see the `scoreAsOf` test.
    score: { challenger: 9, challengee: 9 },
  };

  readonly writes: { line: string }[] = [];

  async findById(): Promise<unknown> {
    return this.game;
  }

  async cyclesOf(): Promise<unknown[]> {
    return this.rows.filter((row) => row !== null);
  }

  async writeBanter(_gameId: string, cycleNo: number, line: string): Promise<boolean> {
    // `WHERE banter IS NULL AND resolved_at IS NOT NULL` — the reason a
    // redelivered job, a retry and two workers reduce to exactly one match.
    const row = this.rows.find((candidate) => candidate?.['cycleNo'] === cycleNo);
    if (row === undefined || row === null) return false;
    if (row['banter'] !== null || row['resolvedAt'] === null) return false;
    row['banter'] = line;
    this.writes.push({ line });
    return true;
  }

  /*
   * `RpsGameStore.picksOf` is a **static**, so the service reads the real one
   * off the real class whatever this fake is. That is why the rows below carry
   * `p1Reveal`/`p2Reveal` rather than a `picks` object: the projection under
   * test is the production one.
   */
}

describe('the RPS trash-talk bot (P84c)', () => {
  let provider: FakeAiProvider;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;
  let flags: FakeFlags;
  let store: FakeGameStore;

  const build = (options: { answer?: string; prompt?: Record<string, unknown> } = {}) => {
    provider = new FakeAiProvider({ answer: options.answer ?? ANSWER });
    const ai = new AiService(
      new FakePromptStore([banterPrompt(options.prompt)]) as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      new FakeUsageService() as never,
      config as never,
      entitlements as never,
      openIntegrationGate(),
    );
    return new RpsBanterService(store as never, config as never, flags as never, ai);
  };

  beforeEach(() => {
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
    flags = new FakeFlags();
    store = new FakeGameStore();
  });

  /* ------------------------------------------------------------ the writing */

  it('writes one line about a resolved cycle', async () => {
    const service = build();

    expect(await service.write(GAME, 2, NOW)).toBe('written');
    expect(store.writes).toEqual([{ line: 'Rock, meet paper. That is one apiece.' }]);
  });

  it('shows the model a scoreboard and nothing about either player', async () => {
    await build().write(GAME, 2, NOW);

    expect(provider.lastPrompt).toContain('Cycle 2 of best-of-3');
    expect(provider.lastPrompt).toContain('challenger played rock');
    expect(provider.lastPrompt).toContain('Score 1–1');
    // The whole of the q340 argument, as an assertion: a model that was never
    // told a name cannot put one in a line two people are about to read.
    expect(provider.lastPrompt).not.toContain(CHALLENGER);
    expect(provider.lastPrompt).not.toContain(CHALLENGEE);
    expect(provider.lastPrompt).not.toContain(EVENT);
    expect(provider.lastPrompt).not.toContain(GAME);
  });

  it('scores the cycle it is about, not the game as it stands now', async () => {
    // A job can be retried, or run behind a backed-up worker, long after a
    // third cycle has moved `rps_games.score` on. A line that described the
    // scoreboard of a different hand would be worse than no line — so the
    // score is recomputed from the cycles up to this one (P64's rule).
    store.rows.push({
      gameId: GAME,
      cycleNo: 3,
      result: { kind: 'played', reason: 'played', winner: 'challenger' },
      resolvedAt: NOW,
      banter: null,
      p1Reveal: 'rock',
      p2Reveal: 'scissors',
    });

    await build().write(GAME, 2, NOW);

    expect(provider.lastPrompt).toContain('Score 1–1');
    expect(provider.lastPrompt).not.toContain('Score 9–9');
    expect(provider.lastPrompt).not.toContain('Score 2–1');
  });

  it('refuses a line longer than the deployment allows, rather than cutting it', async () => {
    config.set('rps.trash_talk_max_length', 20);
    const service = build();

    // Half a joke broadcast to two people is worse than the silence this
    // feature's ordinary state already is.
    expect(await service.write(GAME, 2, NOW)).toBe('unavailable');
    expect(store.writes).toEqual([]);
  });

  it('refuses a line that is more than one line', async () => {
    const service = build({ answer: JSON.stringify({ line: 'Nice.\nVery nice.' }) });

    expect(await service.write(GAME, 2, NOW)).toBe('unavailable');
  });

  it('refuses prose instead of JSON', async () => {
    const service = build({ answer: 'Sure! Here is a bit of banter for you:' });

    expect(await service.write(GAME, 2, NOW)).toBe('unavailable');
  });

  it('never rewrites a line both players have already read', async () => {
    const service = build();
    await service.write(GAME, 2, NOW);

    // A redelivered job. The conditional update is what makes this one write
    // rather than two, and the service short-circuits above it as well.
    expect(await service.write(GAME, 2, NOW)).toBe('already');
    expect(store.writes).toHaveLength(1);
    expect(provider.callCount).toBe(1);
  });

  it('does nothing for a cycle that has not resolved', async () => {
    (store.cycleRow as Record<string, unknown>)['resolvedAt'] = null;
    const service = build();

    // The prompt is grounded in how the cycle ended, so a line beside an
    // unresolved cycle would be a sentence about something that has not
    // happened — which the database CHECK also refuses.
    expect(await service.write(GAME, 2, NOW)).toBe('gone');
    expect(provider.callCount).toBe(0);
  });

  it('does nothing for a game that has gone', async () => {
    store.game = null;
    const service = build();

    expect(await service.write(GAME, 2, NOW)).toBe('gone');
    expect(provider.callCount).toBe(0);
  });

  it('bounds the provider call with a worker’s timeout, not a person’s', async () => {
    // The service measures the bound it has left off the clock; frozen, the
    // figure is the bound itself rather than the bound less a loaded machine's
    // millisecond (a 19 999 found at TASK-096).
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    onTestFinished(() => clock.mockRestore());
    await build().write(GAME, 2, NOW);

    expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(15_000);
  });

  /* ------------------------------------------------ the quota and the switch */

  it('asks `can()` nothing, because there is no account and nothing sells this', async () => {
    await build().write(GAME, 2, NOW);

    expect(entitlements.asked).toEqual([]);
    expect(provider.callCount).toBe(1);
  });

  it('still refuses at the prompt’s own daily limit — the cost ceiling that remains', async () => {
    const service = build({ prompt: { dailyLimit: 0 } });

    expect(await service.write(GAME, 2, NOW)).toBe('unavailable');
    expect(provider.callCount).toBe(0);
  });

  it('reaches no vendor at all when the flag is off', async () => {
    flags.on = false;
    const service = build();

    expect(await service.write(GAME, 2, NOW)).toBe('unavailable');
    expect(provider.callCount).toBe(0);
    expect(store.writes).toEqual([]);
  });

  it('reaches no vendor at all when the kill switch is off', async () => {
    config.set('ai.enabled', false);
    const service = build();

    expect(await service.write(GAME, 2, NOW)).toBe('unavailable');
    // A switch that refuses after the vendor has been paid is not a switch.
    expect(provider.callCount).toBe(0);
    expect(store.writes).toEqual([]);
  });

  it('is unavailable with no prompt registered, before anything is spent', async () => {
    config.set('rps.trash_talk_prompt_key', 'rps.not_written_yet');

    expect(await build().write(GAME, 2, NOW)).toBe('unavailable');
    expect(provider.callCount).toBe(0);
  });

  /* ------------------------------------------------------------ the reading */

  describe('renderable()', () => {
    it('is true only while both the flag and the kill switch are on', async () => {
      const service = build();
      expect(await service.renderable()).toBe(true);

      flags.on = false;
      expect(await service.renderable()).toBe(false);

      flags.on = true;
      config.set('ai.enabled', false);
      expect(await service.renderable()).toBe(false);
    });

    it('fails closed when a gate cannot be read', async () => {
      const service = new RpsBanterService(
        store as never,
        { get: async () => Promise.reject(new Error('the config store is unreachable')) } as never,
        flags as never,
        null,
      );

      expect(await service.renderable()).toBe(false);
    });
  });
});
