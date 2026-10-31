/**
 * `GameEvents` — what the two players are told (`RPS-4`, `RPS-5`, `NOT-2`; P60).
 *
 * Every trigger is checked against the catalogue's declared variables through
 * the real `assertVariables` path: the fake notification service below refuses
 * a trigger the way `NotificationsService.trigger` would, so a variable the copy
 * needs and the trigger forgot fails here rather than in a worker log.
 */

import { describe, expect, it, vi } from 'vitest';
import { notificationTemplate } from '@jeiger/contracts';

import { GameEvents, outcomeTextFor, scoreTextFor } from '../../../src/modules/game/game.events.js';
import { CHALLENGEE, CHALLENGER, EVENT_ID, GAME_ID, gameRow } from './support/game-fakes.js';

interface Trigger {
  templateKey: string;
  recipients: { userId?: string }[];
  variables: Record<string, unknown>;
  idempotencyKey: string;
}

function build(
  options: { title?: string | null; brokenFacts?: boolean; failFirst?: boolean } = {},
) {
  const triggers: Trigger[] = [];
  let calls = 0;
  const notifications = {
    trigger: vi.fn(async (trigger: Trigger) => {
      calls += 1;
      if (options.failFirst === true && calls === 1) throw new Error('redis down');
      const definition = notificationTemplate(trigger.templateKey);
      if (definition === undefined) throw new Error(`uncatalogued ${trigger.templateKey}`);
      for (const variable of definition.variables) {
        if (!(variable in trigger.variables)) {
          throw new Error(`${trigger.templateKey} is missing ${variable}`);
        }
      }
      triggers.push(trigger);
      return { notificationId: 'n', enqueued: trigger.recipients.length };
    }),
  };
  const bus = { publish: vi.fn(async () => undefined) };
  const negotiation = {
    invitationFacts: vi.fn(async () => {
      if (options.brokenFacts === true) throw new Error('db down');
      return options.title === null ? undefined : { title: options.title ?? 'Dinner at Lupa' };
    }),
  };
  const events = new GameEvents(bus as never, notifications as never, negotiation as never);
  return { events, triggers, bus, notifications };
}

const CLOSES = new Date('2026-09-17T09:30:00.000Z');
const NOW = new Date('2026-09-17T09:00:00.000Z');

describe('accepted (PDD §9.1: "notify both (Play deep link)")', () => {
  it('publishes game.created and tells both players the first window is open', async () => {
    const harness = build();
    await harness.events.created(gameRow({ state: 'InProgress', currentCycle: 1 }));

    expect(harness.bus.publish).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'game.created' }),
    );
    expect(harness.triggers).toEqual([
      {
        templateKey: 'new.rps_accepted',
        recipients: [{ userId: CHALLENGER }, { userId: CHALLENGEE }],
        variables: {
          gameId: GAME_ID,
          eventId: EVENT_ID,
          eventTitle: 'Dinner at Lupa',
          bestOf: 3,
          minutesLeft: 30,
        },
        idempotencyKey: `rps-accepted:${GAME_ID}`,
      },
    ]);
  });
});

describe('cycle opened (RPS-4: "at the start of every cycle")', () => {
  it('sends each player their own score', async () => {
    const harness = build();
    await harness.events.cycleOpened(
      gameRow({ state: 'InProgress', currentCycle: 2, score: { challenger: 1, challengee: 0 } }),
      2,
      CLOSES,
      { notify: true, now: NOW },
    );

    expect(harness.bus.publish).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'rps.cycle_opened' }),
    );
    expect(
      harness.triggers.map((t) => [t.recipients[0]?.userId, t.variables['scoreText']]),
    ).toEqual([
      [CHALLENGER, 'You 1, your opponent 0'],
      [CHALLENGEE, 'You 0, your opponent 1'],
    ]);
    expect(harness.triggers[0]?.variables).toMatchObject({ cycleNo: 2, minutesLeft: 30 });
    expect(new Set(harness.triggers.map((t) => t.idempotencyKey)).size).toBe(2);
  });

  it('publishes but does not notify a window that accepting already announced', async () => {
    const harness = build();
    await harness.events.cycleOpened(gameRow(), 1, CLOSES, { notify: false, now: NOW });

    expect(harness.bus.publish).toHaveBeenCalledTimes(1);
    expect(harness.notifications.trigger).not.toHaveBeenCalled();
  });
});

describe('countdown', () => {
  it('goes to the one seat named, keyed by the reminder job', async () => {
    const harness = build();
    await harness.events.countdown(gameRow(), {
      seat: 'challengee',
      cycleNo: 1,
      minutesLeft: 10,
      idempotencyKey: 'rps-reminder:x',
    });

    expect(harness.triggers).toEqual([
      {
        templateKey: 'new.rps_countdown',
        recipients: [{ userId: CHALLENGEE }],
        variables: { gameId: GAME_ID, eventTitle: 'Dinner at Lupa', cycleNo: 1, minutesLeft: 10 },
        idempotencyKey: 'rps-reminder:x',
      },
    ]);
  });
});

describe('result (RPS-5: "both notified")', () => {
  it('tells the winner and the loser different sentences', async () => {
    const harness = build();
    await harness.events.result(gameRow(), {
      winnerId: CHALLENGEE,
      loserId: CHALLENGER,
      byForfeit: true,
    });

    expect(
      harness.triggers.map((t) => [t.recipients[0]?.userId, t.variables['outcomeText']]),
    ).toEqual([
      [CHALLENGEE, outcomeTextFor(true, true)],
      [CHALLENGER, outcomeTextFor(false, true)],
    ]);
    expect(harness.triggers.map((t) => t.idempotencyKey)).toEqual([
      `rps-result:${GAME_ID}:${CHALLENGEE}`,
      `rps-result:${GAME_ID}:${CHALLENGER}`,
    ]);
  });

  it("the winner's failed enqueue does not silence the loser's", async () => {
    const harness = build({ failFirst: true });
    await expect(
      harness.events.result(gameRow(), {
        winnerId: CHALLENGER,
        loserId: CHALLENGEE,
        byForfeit: false,
      }),
    ).resolves.toBeUndefined();
    expect(harness.triggers.map((t) => t.recipients[0]?.userId)).toEqual([CHALLENGEE]);
  });
});

describe('never failing the move', () => {
  it('a missing title still sends, with a neutral phrase', async () => {
    const harness = build({ title: null });
    await harness.events.created(gameRow());
    expect(harness.triggers[0]?.variables['eventTitle']).toBe('your event');
  });

  it('an unreadable title still sends', async () => {
    const harness = build({ brokenFacts: true });
    await harness.events.fellBack(gameRow(), 'server_outage');
    expect(harness.triggers[0]?.templateKey).toBe('new.rps_fallback');
  });

  it('a publish failure is swallowed and the notification still goes', async () => {
    const harness = build();
    harness.bus.publish.mockRejectedValueOnce(new Error('redis down'));
    await expect(harness.events.created(gameRow())).resolves.toBeUndefined();
    expect(harness.triggers).toHaveLength(1);
  });
});

describe('the sentences', () => {
  it('reads the score from each seat', () => {
    expect(scoreTextFor('challenger', { challenger: 2, challengee: 1 })).toBe(
      'You 2, your opponent 1',
    );
    expect(scoreTextFor('challengee', { challenger: 2, challengee: 1 })).toBe(
      'You 1, your opponent 2',
    );
  });

  it('never says who pays ambiguously', () => {
    // TASK-211: a suggestion — the loser is asked, nothing is charged yet.
    expect(outcomeTextFor(true, false)).toMatch(/opponent decides/u);
    expect(outcomeTextFor(false, false)).toMatch(
      /Will you pay.*Nothing is charged until you confirm/u,
    );
  });
});
