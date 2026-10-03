/**
 * The edges of calls (TASK-104a · `SOC-3`): the `call.updated` → socket
 * relay, the read-only Social ▸ Calls API, and what erasure and export do.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  AdminCallSchema,
  CallRulesSchema,
  CallStatsSchema,
  configKey,
  type ConfigKey,
} from '@jeiger/contracts';

import { AdminCallsController } from '../../../src/modules/social/calls/admin-calls.controller.js';
import { CallDataRightsContributor } from '../../../src/modules/social/calls/call-data-rights.contributor.js';
import { CallSocketRelay } from '../../../src/modules/social/calls/call-socket.relay.js';
import { CallQualityReportRow, CallRow } from '../../../src/modules/social/entities/call.entity.js';

const CALLER = '11111111-1111-4111-8111-111111111111';
const CALLEE = '22222222-2222-4222-8222-222222222222';
const CALL_ID = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-10-03T12:00:00.000Z');

function row(overrides: Partial<CallRow> = {}): CallRow {
  return Object.assign(new CallRow(), {
    id: CALL_ID,
    conversationId: '55555555-5555-4555-8555-555555555555',
    callerId: CALLER,
    calleeId: CALLEE,
    media: 'audio',
    status: 'ringing',
    endReason: null,
    provider: 'jitsi',
    callerCountry: 'GB',
    ringExpiresAt: new Date(NOW.getTime() + 45_000),
    answeredAt: null,
    endsBy: null,
    endedAt: null,
    durationSeconds: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  });
}

const envelope = (payload: unknown) => ({ payload }) as never;

describe('CallSocketRelay', () => {
  function build(found: CallRow | null) {
    const gateway = { emitCall: vi.fn(async () => undefined) };
    const store = { find: vi.fn(async () => found) };
    return {
      relay: new CallSocketRelay(store as never, gateway as never, () => NOW),
      gateway,
      store,
    };
  }

  it('sends the call as it stands now, re-read rather than taken from the payload', async () => {
    const { relay, gateway } = build(
      row({ status: 'active', answeredAt: NOW, endsBy: new Date(NOW.getTime() + 3_600_000) }),
    );
    await relay.handle(envelope({ callId: CALL_ID, status: 'ringing' }));
    expect(gateway.emitCall).toHaveBeenCalledWith(
      expect.objectContaining({ id: CALL_ID, status: 'active' }),
    );
  });

  it('never rings a phone for a ring whose time has passed — a late redelivery stays silent', async () => {
    const { relay, gateway } = build(row({ ringExpiresAt: new Date(NOW.getTime() - 1) }));
    await relay.handle(envelope({ callId: CALL_ID }));
    expect(gateway.emitCall).not.toHaveBeenCalled();
  });

  it('swallows what it cannot do: no call id, a call that is gone, a failing read', async () => {
    const { relay, gateway, store } = build(null);
    await relay.handle(envelope({}));
    await relay.handle(envelope({ callId: CALL_ID }));
    store.find.mockRejectedValueOnce(new Error('db down'));
    await relay.handle(envelope({ callId: CALL_ID }));
    expect(gateway.emitCall).not.toHaveBeenCalled();
  });
});

describe('AdminCallsController', () => {
  function build() {
    const store = {
      figures: vi.fn(async (_since: Date) => ({
        total: 10,
        live: 1,
        answered: 6,
        busy: 2,
        byEndReason: [
          { endReason: 'hung_up' as const, count: 6 },
          { endReason: 'busy' as const, count: 2 },
          { endReason: 'missed' as const, count: 1 },
        ],
        byMedia: [
          { media: 'audio' as const, count: 7 },
          { media: 'video' as const, count: 3 },
        ],
        byCountry: [
          { country: 'GB', count: 9 },
          { country: null, count: 1 },
        ],
        medianDurationSeconds: 245 as number | null,
      })),
      qualityFigures: vi.fn(async () => ({
        reports: 4,
        rtt: { p50: 80, p95: 210 },
        jitter: null,
        loss: { p50: 0.5, p95: 3 },
        relayedShare: 1,
      })),
      find: vi.fn(async (id: string) =>
        id === CALL_ID
          ? row({
              status: 'ended',
              endReason: 'reported',
              answeredAt: NOW,
              endsBy: NOW,
              endedAt: NOW,
              durationSeconds: 0,
              callerCountry: 'GB',
            })
          : null,
      ),
      qualityOf: vi.fn(async () => [
        Object.assign(new CallQualityReportRow(), {
          callId: CALL_ID,
          userId: CALLER,
          rttMs: 90,
          jitterMs: 4,
          packetLossPct: '1.25',
          bitrateKbps: 48,
          setupMs: 900,
          relayed: true,
          reportedAt: NOW,
        }),
      ]),
    };
    const config = { get: vi.fn(async (key: ConfigKey) => configKey(key)?.default) };
    const jitsi = {
      status: vi.fn(async () => ({
        name: 'jitsi' as const,
        configured: false,
        domain: 'meet.example.org',
        appId: null,
        audience: 'jitsi',
      })),
    };
    return {
      controller: new AdminCallsController(store as never, config as never, jitsi as never),
      store,
    };
  }

  it('reads the rules in force and whether the provider is deployed', async () => {
    const rules = await build().controller.rules();
    expect(CallRulesSchema.parse(rules)).toEqual({
      limits: { ringTimeoutSeconds: 45, maxDurationMinutes: 60, perDay: null, video: true },
      relayOnly: true,
      requireReply: true,
      conversationKinds: ['direct', 'match'],
      provider: {
        name: 'jitsi',
        configured: false,
        domain: 'meet.example.org',
        appId: null,
        audience: 'jitsi',
      },
    });
  });

  it('counts, with the answer rate leaving busy calls out — and names nobody', async () => {
    const { controller, store } = build();
    const stats = await controller.stats({ days: 7 });
    expect(CallStatsSchema.parse(stats)).toMatchObject({
      days: 7,
      total: 10,
      answerRate: 0.75,
      medianDurationSeconds: 245,
    });
    expect(JSON.stringify(stats)).not.toContain(CALLER);
    const since = store.figures.mock.calls[0]?.[0] ?? new Date(0);
    expect(Date.now() - since.getTime()).toBeGreaterThanOrEqual(7 * 86_400_000 - 1_000);
  });

  it('answers a null rate when nothing was placed', async () => {
    const { controller, store } = build();
    store.figures.mockResolvedValueOnce({
      total: 0,
      live: 0,
      answered: 0,
      busy: 0,
      byEndReason: [],
      byMedia: [],
      byCountry: [],
      medianDurationSeconds: null,
    });
    expect((await controller.stats({})).answerRate).toBeNull();
  });

  it('shows one call’s facts for a case, never its content, and 404s an unknown one', async () => {
    const { controller } = build();
    const call = AdminCallSchema.parse(await controller.get({ callId: CALL_ID }));
    expect(call).toMatchObject({ endReason: 'reported', provider: 'jitsi', callerCountry: 'GB' });
    expect(call.quality).toEqual([
      expect.objectContaining({ userId: CALLER, packetLossPct: 1.25, relayed: true }),
    ]);
    await expect(
      controller.get({ callId: '99999999-9999-4999-8999-999999999999' }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('CallDataRightsContributor', () => {
  it('registers as `calls`, forgets a person’s side and deletes their measurements, and exports both', async () => {
    const registered: {
      name: string;
      erase: (id: string) => Promise<unknown>;
      exportFor: (id: string) => Promise<unknown>;
    }[] = [];
    const store = {
      erase: vi.fn(async () => ({ quality: 2, calls: 5 })),
      callsOf: vi.fn(async () => [row({ status: 'ended', endReason: 'missed', endedAt: NOW })]),
      qualityReportsOf: vi.fn(async () => [
        Object.assign(new CallQualityReportRow(), {
          callId: CALL_ID,
          userId: CALLER,
          rttMs: 1,
          jitterMs: null,
          packetLossPct: null,
          bitrateKbps: null,
          setupMs: null,
          relayed: null,
          reportedAt: NOW,
        }),
      ]),
    };
    const contributor = new CallDataRightsContributor(
      { register: (entry: never) => registered.push(entry) } as never,
      store as never,
    );
    contributor.onModuleInit();

    const entry = registered[0];
    expect(entry?.name).toBe('calls');
    expect(await entry?.erase(CALLER)).toEqual({
      removed: { call_quality_reports: 2 },
      retained: { calls_anonymised: 5 },
    });
    expect(await entry?.exportFor(CALLER)).toMatchObject({
      calls: [expect.objectContaining({ id: CALL_ID, endReason: 'missed' })],
      quality: [expect.objectContaining({ callId: CALL_ID, rttMs: 1, packetLossPct: null })],
    });
  });
});
