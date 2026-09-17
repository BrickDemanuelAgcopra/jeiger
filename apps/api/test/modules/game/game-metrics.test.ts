/**
 * `GameMetrics` against a fake meter: the registry's names, the closed
 * attributes, and the two small rules (a fallback is also a match ending; a
 * negative lag is recorded as zero).
 */

import { describe, expect, it } from 'vitest';

import { GameMetrics } from '../../../src/modules/game/game-metrics.js';
import { METRICS } from '../../../src/telemetry/metrics.constants.js';

function fakeMeter() {
  const recorded: { name: string; value: number; attributes: unknown }[] = [];
  const instrument = (name: string) => ({
    add: (value: number, attributes?: unknown) => recorded.push({ name, value, attributes }),
    record: (value: number, attributes?: unknown) => recorded.push({ name, value, attributes }),
  });
  return {
    recorded,
    meter: { createCounter: instrument, createHistogram: instrument } as never,
  };
}

describe('GameMetrics', () => {
  it('records under the registry names with closed attributes only', () => {
    const { meter, recorded } = fakeMeter();
    const metrics = new GameMetrics(meter);

    metrics.cycleResolved('forfeit');
    metrics.matchEnded('decided');
    metrics.fellBack('server_outage');
    metrics.deadlineLag(-3, 'decided');
    metrics.reminder('scheduled', 4);
    metrics.reminder('cancelled', 0);

    expect(recorded).toEqual([
      { name: METRICS.gameCyclesResolved.name, value: 1, attributes: { kind: 'forfeit' } },
      { name: METRICS.gameMatchesEnded.name, value: 1, attributes: { outcome: 'decided' } },
      { name: METRICS.gameFallbacks.name, value: 1, attributes: { reason: 'server_outage' } },
      { name: METRICS.gameMatchesEnded.name, value: 1, attributes: { outcome: 'fallback' } },
      { name: METRICS.gameDeadlineLag.name, value: 0, attributes: { outcome: 'decided' } },
      { name: METRICS.gameReminders.name, value: 4, attributes: { outcome: 'scheduled' } },
    ]);
  });
});
