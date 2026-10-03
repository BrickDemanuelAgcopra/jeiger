/**
 * Calls against a real PostgreSQL (`SOC-3`; TASK-104a · ADR-155).
 *
 * What the in-memory store in `calls.test.ts` cannot prove:
 *
 * 1. **The migration's CHECKs**, each constructed in the state it refuses.
 * 2. **The lifecycle through the real SQL** — `CallService` over the real
 *    `CallStore` (ring → answer → hang up, the duration computed by the CTE
 *    move), with only conversations, messages, the flag, config, the relay
 *    and the bus faked.
 * 3. **One live call per person under the advisory locks**: five people ring
 *    one callee at once and exactly one call rings; the store is made to pause
 *    between "is anybody busy?" and the insert, so the overlap is forced
 *    rather than hoped for.
 * 4. **The figures' SQL** (counts, percentiles, the relayed share) and
 *    **erasure**, which ends a live call before forgetting its party.
 */

import { jwtVerify } from 'jose';
import { DataSource, type EntityManager } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configKey, type ConfigKey } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateCalls1789010480000 } from '../../src/migrations/1789010480000-CreateCalls.js';
import { CallRejectedError } from '../../src/modules/social/calls/call-errors.js';
import { CallService } from '../../src/modules/social/calls/call.service.js';
import { CallStore, type NewCall } from '../../src/modules/social/calls/call.store.js';
import { JitsiTokenService } from '../../src/modules/social/calls/jitsi-provider.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 12,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const CALLEE = '22222222-2222-4222-8222-222222222222';
const callerN = (n: number) => `1111111${String(n)}-1111-4111-8111-111111111111`;
/** One two-person conversation per caller, with the callee. */
const conversationOf = (caller: string) =>
  `5555555${caller.slice(7, 8)}-5555-4555-8555-555555555555`;

const principal = (id: string) => ({ id, sessionId: `s-${id}` }) as never;

/** Jitsi chosen and configured; everything else at its catalogued default. */
const config = {
  get: async (key: ConfigKey) => {
    if (key === 'calls.rtc_provider') return 'jitsi';
    if (key === 'calls.jitsi')
      return { domain: 'meet.example.org', appId: 'jeiger', audience: 'jitsi' };
    return configKey(key)?.default;
  },
};
const fromGB = { flags: { country: 'GB' }, config: {}, entitlement: {} } as never;

/** A store that waits between the busy check and the insert, to force two starts to overlap. */
class PausingCallStore extends CallStore {
  pauseMs = 0;
  override async hasLiveCall(manager: EntityManager, userId: string): Promise<boolean> {
    const busy = await super.hasLiveCall(manager, userId);
    if (this.pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, this.pauseMs));
    return busy;
  }
  override async insert(manager: EntityManager, call: NewCall) {
    return super.insert(manager, call);
  }
}

describe('calls against a real PostgreSQL', () => {
  let dataSource: DataSource;
  let store: PausingCallStore;
  let service: CallService;
  const events = { callUpdated: vi.fn(async () => undefined) };

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      // No foreign key leaves the two call tables, so they need no other migration.
      await new CreateCalls1789010480000().up(runner);
    } finally {
      await runner.release();
    }

    store = new PausingCallStore(dataSource);
    const conversations = {
      requireParticipant: async (conversationId: string, userId: string) => ({
        conversation: {
          id: conversationId,
          kind: 'direct',
          subjectType: null,
          subjectId: null,
          createdAt: new Date(0),
        },
        self: { userId },
      }),
      activeParticipants: async (conversationId: string) => {
        const caller = `1111111${conversationId.slice(7, 8)}-1111-4111-8111-111111111111`;
        return [{ userId: caller }, { userId: CALLEE }];
      },
    };
    service = new CallService(
      store,
      conversations as never,
      { page: async () => [{ senderId: CALLEE, kind: 'text' }] } as never,
      { isGated: () => false, maySend: async () => ({ allowed: true }) } as never,
      { isBlockedEitherWay: async () => false } as never,
      { isRestricted: async () => false } as never,
      { isOn: async () => true } as never,
      config as never,
      // The real token service: each start and accept signs a real room token.
      new JitsiTokenService(config as never, { optional: () => 'integration-secret' } as never),
      events as never,
      { add: async () => undefined } as never,
      { file: async () => ({ reportId: 'r', caseId: 'c' }) } as never,
    );
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    store.pauseMs = 0;
    await dataSource.query('TRUNCATE calls CASCADE');
  });

  /* ----------------------------------------------------- the constraints */

  describe('the CHECKs the migration writes', () => {
    async function insert(columns: Record<string, unknown>) {
      const row = {
        conversation_id: conversationOf(callerN(1)),
        caller_id: callerN(1),
        callee_id: CALLEE,
        media: 'audio',
        status: 'ringing',
        provider: 'jitsi',
        ring_expires_at: new Date(),
        ...columns,
      };
      const names = Object.keys(row);
      return dataSource.query(
        `INSERT INTO calls (${names.join(', ')})
         VALUES (${names.map((_, index) => `$${String(index + 1)}`).join(', ')}) RETURNING id`,
        Object.values(row),
      );
    }

    it.each([
      ['an unknown media', { media: 'hologram' }, 'calls_media_check'],
      ['an unknown provider', { provider: 'none2' }, 'calls_provider_check'],
      [
        'an unknown end reason',
        { status: 'ended', end_reason: 'vanished', ended_at: new Date() },
        'calls_end_reason_check',
      ],
      [
        'an ended call with no reason',
        { status: 'ended', ended_at: new Date() },
        'calls_ended_check',
      ],
      [
        'an ended call with no time',
        { status: 'ended', end_reason: 'missed' },
        'calls_ended_at_check',
      ],
      ['an end time on a live call', { ended_at: new Date() }, 'calls_ended_at_check'],
      ['a reason on a live call', { end_reason: 'hung_up' }, 'calls_ended_check'],
      ['an active call with no answer', { status: 'active' }, 'calls_answered_check'],
      ['a ringing call already answered', { answered_at: new Date() }, 'calls_ringing_check'],
      [
        'a busy call that was answered',
        { status: 'ended', end_reason: 'busy', ended_at: new Date(), answered_at: new Date() },
        'calls_busy_check',
      ],
      ['a duration on a ring', { duration_seconds: 5 }, 'calls_duration_check'],
      ['somebody calling themselves', { callee_id: callerN(1) }, 'calls_self_check'],
    ])('refuses %s', async (_label, columns, constraint) => {
      await expect(insert(columns)).rejects.toThrow(constraint);
    });

    it('lets erasure forget both sides of a call', async () => {
      await expect(
        insert({
          caller_id: null,
          callee_id: null,
          status: 'ended',
          end_reason: 'missed',
          ended_at: new Date(),
        }),
      ).resolves.toHaveLength(1);
    });

    it('bounds a measurement and keeps one per party', async () => {
      const [{ id }] = (await insert({})) as [{ id: string }];
      await expect(
        dataSource.query(
          `INSERT INTO call_quality_reports (call_id, user_id, packet_loss_pct) VALUES ($1, $2, 101)`,
          [id, CALLEE],
        ),
      ).rejects.toThrow('call_quality_loss_check');
      await store.upsertQuality(id, CALLEE, { rttMs: 100 });
      await store.upsertQuality(id, CALLEE, { rttMs: 40, packetLossPct: 1.5 });
      const rows = await store.qualityOf(id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ rttMs: 40, packetLossPct: '1.50' });
    });
  });

  /* ------------------------------------------------------ the lifecycle */

  it('rings, answers and hangs up through the real SQL, with the duration the move computes', async () => {
    const caller = callerN(1);
    const session = await service.start(principal(caller), conversationOf(caller), 'audio', fromGB);
    expect(session.call.status).toBe('ringing');
    const { payload } = await jwtVerify(
      session.jitsi.jwt,
      new TextEncoder().encode('integration-secret'),
      { algorithms: ['HS256'], issuer: 'jeiger', audience: 'jitsi', subject: 'meet.example.org' },
    );
    const [written] = (await dataSource.query(`SELECT id FROM calls`)) as [{ id: string }];
    expect(payload.room).toBe(`jeiger-${written.id}`);

    const answered = await service.accept(principal(CALLEE), session.call.id, fromGB);
    expect(answered.call.status).toBe('active');
    expect(answered.call.endsBy).not.toBeNull();

    await dataSource.query(
      `UPDATE calls SET answered_at = answered_at - interval '95 seconds' WHERE id = $1`,
      [session.call.id],
    );
    const ended = await service.end(principal(caller), session.call.id);
    expect(ended).toMatchObject({ status: 'ended', endReason: 'hung_up' });
    expect(ended.durationSeconds).toBeGreaterThanOrEqual(95);
    expect(ended.durationSeconds).toBeLessThan(100);

    const history = await service.history(principal(CALLEE), 10);
    expect(history.items.map((item) => item.id)).toEqual([session.call.id]);
  });

  it('settles a ring whose time passed when a party touches it, under the row lock', async () => {
    const caller = callerN(1);
    const session = await service.start(principal(caller), conversationOf(caller), 'audio', fromGB);
    // From Node's clock, never the container's `now()`: the two drift (the recorded clock-skew trap).
    await dataSource.query(`UPDATE calls SET ring_expires_at = $2 WHERE id = $1`, [
      session.call.id,
      new Date(Date.now() - 1_000),
    ]);

    const refused = await service
      .accept(principal(CALLEE), session.call.id, fromGB)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CallRejectedError);
    expect((refused as CallRejectedError).reason).toBe('call_ended');
    const [row] = (await dataSource.query(`SELECT status, end_reason FROM calls WHERE id = $1`, [
      session.call.id,
    ])) as [{ status: string; end_reason: string }];
    expect(row).toEqual({ status: 'ended', end_reason: 'missed' });
  });

  /* ------------------------------------------------- one live call each */

  it('lets exactly one of five simultaneous callers ring the same person; the rest hear busy', async () => {
    store.pauseMs = 150;
    const callers = [1, 2, 3, 4, 5].map(callerN);
    const sessions = await Promise.all(
      callers.map(async (caller) =>
        service.start(principal(caller), conversationOf(caller), 'audio', fromGB),
      ),
    );

    expect(sessions.filter((session) => session.call.status === 'ringing')).toHaveLength(1);
    expect(sessions.filter((session) => session.call.endReason === 'busy')).toHaveLength(4);
    const [live] = (await dataSource.query(
      `SELECT count(*)::int AS n FROM calls WHERE status <> 'ended' AND (caller_id = $1 OR callee_id = $1)`,
      [CALLEE],
    )) as [{ n: number }];
    expect(live.n).toBe(1);
  });

  it('turns a double press into one ring and one busy refusal', async () => {
    store.pauseMs = 150;
    const caller = callerN(1);
    const results = await Promise.allSettled([
      service.start(principal(caller), conversationOf(caller), 'audio', fromGB),
      service.start(principal(caller), conversationOf(caller), 'audio', fromGB),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({ reason: 'busy' });
  });

  /* ---------------------------------------------- figures and erasure */

  it('counts calls and measurements the way the console reads them', async () => {
    const first = await service.start(
      principal(callerN(1)),
      conversationOf(callerN(1)),
      'video',
      fromGB,
    );
    await service.accept(principal(CALLEE), first.call.id, fromGB);
    await service.end(principal(CALLEE), first.call.id);
    const second = await service.start(
      principal(callerN(2)),
      conversationOf(callerN(2)),
      'audio',
      fromGB,
    );
    await service.decline(principal(CALLEE), second.call.id);
    await store.upsertQuality(first.call.id, CALLEE, {
      rttMs: 100,
      packetLossPct: 2,
      relayed: true,
    });
    await store.upsertQuality(first.call.id, callerN(1), { rttMs: 200, relayed: false });

    const since = new Date(Date.now() - 86_400_000);
    const figures = await store.figures(since);
    expect(figures).toMatchObject({ total: 2, live: 0, answered: 1, busy: 0 });
    expect(figures.byEndReason).toEqual(
      expect.arrayContaining([
        { endReason: 'hung_up', count: 1 },
        { endReason: 'declined', count: 1 },
      ]),
    );
    expect(figures.byCountry).toEqual([{ country: 'GB', count: 2 }]);
    expect(figures.medianDurationSeconds).toBe(0);

    const quality = await store.qualityFigures(since);
    expect(quality).toMatchObject({ reports: 2, relayedShare: 0.5, loss: { p50: 2, p95: 2 } });
    expect(quality.rtt?.p50).toBe(150);
    expect(quality.jitter).toBeNull();
  });

  it('erases a person: a live call is ended, their side forgotten, their measurements gone', async () => {
    const caller = callerN(1);
    const live = await service.start(principal(caller), conversationOf(caller), 'audio', fromGB);
    await service.accept(principal(CALLEE), live.call.id, fromGB);
    await store.upsertQuality(live.call.id, CALLEE, { rttMs: 50 });
    await store.upsertQuality(live.call.id, caller, { rttMs: 60 });

    expect(await store.erase(CALLEE)).toEqual({ quality: 1, calls: 1 });
    const [row] = (await dataSource.query(`SELECT * FROM calls WHERE id = $1`, [live.call.id])) as [
      Record<string, unknown>,
    ];
    expect(row).toMatchObject({
      status: 'ended',
      end_reason: 'hung_up',
      callee_id: null,
      caller_id: caller,
    });
    expect(await store.qualityReportsOf(caller)).toHaveLength(1);
    // A redelivered erasure finds nothing and succeeds.
    expect(await store.erase(CALLEE)).toEqual({ quality: 0, calls: 0 });
  });
});
