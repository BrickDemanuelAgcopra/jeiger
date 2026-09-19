/**
 * The dating funnel's producers (P75 · `ANA-1`).
 *
 * - `DatingFunnelRecorder`: one counter increment and one `analytics_events`
 *   row per step, no account id, and a failing counter fails nothing;
 * - `DatingEvents`: every committed swipe and match change counts its steps
 *   **whether or not the publish succeeds** — the funnel is about what
 *   happened, not about the bus.
 */

import { describe, expect, it, vi } from 'vitest';

import { DatingFunnelRecorder } from '../../../src/modules/analytics/dating-funnel.recorder.js';
import { DatingEvents } from '../../../src/modules/dating/dating.events.js';
import { METRICS } from '../../../src/telemetry/metrics.constants.js';
import { FakeMeter } from '../../support/fake-meter.js';

const MATCH = '0f7a4f5e-2c1b-4d3e-9a8b-7c6d5e4f3a2b';
const ALEX = '11111111-1111-4111-8111-111111111111';
const SAM = '22222222-2222-4222-8222-222222222222';

function recorder() {
  const meter = new FakeMeter();
  const analytics = { record: vi.fn(async (_event: unknown) => undefined) };
  return {
    meter,
    analytics,
    funnel: new DatingFunnelRecorder(analytics as never, meter as never),
  };
}

describe('DatingFunnelRecorder', () => {
  it('counts the step and writes an analytics_events row with no account id', async () => {
    const { meter, analytics, funnel } = recorder();
    await funnel.record('matched', { entityType: 'match', entityId: MATCH });

    expect(meter.added).toEqual([
      { name: METRICS.datingFunnel.name, value: 1, attributes: { step: 'matched' } },
    ]);
    expect(Object.keys(meter.added[0]!.attributes)).toEqual([...METRICS.datingFunnel.attributes]);
    expect(analytics.record).toHaveBeenCalledWith({
      type: 'dating_funnel.matched',
      entityType: 'match',
      entityId: MATCH,
      region: null,
    });
  });

  it('writes a swipe with no entity at all — a swipe is about two people', async () => {
    const { analytics, funnel } = recorder();
    await funnel.recordAll(['liked', 'superswiped']);
    expect(analytics.record.mock.calls.map(([event]) => event)).toEqual([
      { type: 'dating_funnel.liked', entityType: null, entityId: null, region: null },
      { type: 'dating_funnel.superswiped', entityType: null, entityId: null, region: null },
    ]);
  });

  it('fails nothing when the counter throws: the analytics row is still written', async () => {
    const analytics = { record: vi.fn(async () => undefined) };
    const meter = {
      createCounter: () => ({
        add: () => {
          throw new Error('exporter gone');
        },
      }),
    };
    const funnel = new DatingFunnelRecorder(analytics as never, meter as never);
    await expect(funnel.record('liked')).resolves.toBeUndefined();
    expect(analytics.record).toHaveBeenCalledTimes(1);
  });
});

function build(publish: () => Promise<unknown> = async () => ({})) {
  const funnel = {
    record: vi.fn(async (..._args: unknown[]) => undefined),
    recordAll: vi.fn(async (..._args: unknown[]) => undefined),
  };
  const bus = { publish: vi.fn(publish) };
  return { funnel, events: new DatingEvents(bus as never, funnel as never) };
}

describe('DatingEvents counts the funnel beside every announcement', () => {
  it('a SuperSwipe is a like and a SuperSwipe', async () => {
    const { funnel, events } = build();
    await events.swiped({
      actorId: ALEX,
      targetId: SAM,
      action: 'like',
      mutual: false,
      signal: 'superswipe',
    });
    expect(funnel.recordAll).toHaveBeenCalledWith(['liked', 'superswiped']);
  });

  it('a match, its first move and its expiry; a pause counts nothing', async () => {
    const { funnel, events } = build();
    const base = { matchId: MATCH, userIds: [ALEX, SAM] as const, expiresAt: new Date() };
    await events.matchCreated(base);
    await events.matchUpdated({ ...base, change: 'first_move', actorId: ALEX });
    await events.matchUpdated({ ...base, change: 'paused', actorId: null });
    await events.matchUpdated({ ...base, change: 'expired', actorId: null });

    expect(funnel.record.mock.calls).toEqual([
      ['matched', { entityType: 'match', entityId: MATCH }],
      ['first_move', { entityType: 'match', entityId: MATCH }],
      ['match_expired', { entityType: 'match', entityId: MATCH }],
    ]);
  });

  it('still counts when the bus is down', async () => {
    const { funnel, events } = build(async () => {
      throw new Error('redis gone');
    });
    await events.swiped({ actorId: ALEX, targetId: SAM, action: 'pass', mutual: false });
    expect(funnel.recordAll).toHaveBeenCalledWith(['passed']);
  });
});
