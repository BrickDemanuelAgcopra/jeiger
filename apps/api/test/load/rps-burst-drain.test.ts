/**
 * The cycle-open burst probe restates three facts it cannot import without a
 * build (P60). This keeps them true: a queue renamed in `queue.constants.ts`, or
 * a default `rps.reminders` changed in the catalogue, would otherwise leave the
 * probe watching an empty queue and reporting a wonderfully fast drain.
 */

import { CONFIG_KEYS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { QUEUE_KEY_PREFIX, QUEUE_NAMES } from '../../src/infra/queue/queue.constants.js';
import { CHANNEL_QUEUE_NAMES } from '../../src/modules/notification/processors/channel-queues.js';
import { GAME_FORFEIT_QUEUE } from '../../src/modules/game/game.jobs.js';
import * as drain from './rps-burst-drain.mjs';

describe('rps-burst-drain.mjs agrees with the code it measures', () => {
  it('watches the real prefix and queues', () => {
    expect(drain.QUEUE_KEY_PREFIX).toBe(QUEUE_KEY_PREFIX);
    expect(drain.TIMER_QUEUE).toBe(GAME_FORFEIT_QUEUE);
    expect([...drain.NOTIFICATION_QUEUES].toSorted()).toEqual(
      ['notification', ...CHANNEL_QUEUE_NAMES].toSorted(),
    );
    for (const name of drain.NOTIFICATION_QUEUES) expect(QUEUE_NAMES).toContain(name);
  });

  it('expects one close and two reminders per seat per window, from the catalogued default', () => {
    const reminders = CONFIG_KEYS.find((entry) => entry.key === 'rps.reminders');
    expect(reminders).toBeDefined();
    const offsets = reminders?.default as readonly number[];
    expect(drain.JOBS_PER_WINDOW).toBe(1 + offsets.length * 2);
  });
});
