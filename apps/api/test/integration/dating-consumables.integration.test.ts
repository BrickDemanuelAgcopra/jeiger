/* oxlint-disable no-await-in-loop -- rows are written in an order the
   assertions depend on; the concurrent cases use `Promise.all` on purpose. */
/**
 * Liked You, Notes, SuperSwipe, Spotlight and Discover against PostgreSQL
 * (P68 · `DATE-5`, `DATE-3`; ADR-076).
 *
 * The real migrations, the real `SwipeStore` locks and the real
 * `DatingConsumablesStore`; the wallet, the log and the profile facts are
 * faked (each has its own suite). What this proves and the unit tests cannot:
 *
 *  - the **CHECKs**: a Note without text, text on a SuperSwipe, an anchor on a
 *    SuperSwipe or half an anchor, a Spotlight window that ends before it
 *    starts;
 *  - a SuperSwipe and a Note write **the pair's like and its signal together**,
 *    and a second signal on a liked pair is refused with the credit returned;
 *  - Liked You's population query: live likes on the viewer the viewer has not
 *    answered, with what each carried — and the **blurred vs full** shapes over
 *    those rows (the acceptance), parsed with the contracts schemas;
 *  - two Spotlights used **at once** queue one behind the other under the actor
 *    lock rather than overlap, and `spotlightedAmong` sees exactly the live one;
 *  - two replicas saving the same Discover day keep the **first** set;
 *  - erasure removes both seats of every signal, the windows and the sets.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DatingLikedYouBlurredPageSchema, DatingLikedYouFullPageSchema } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateDatingSwipes1789004000000 } from '../../src/migrations/1789004000000-CreateDatingSwipes.js';
import { CreateDatingConsumables1789004400000 } from '../../src/migrations/1789004400000-CreateDatingConsumables.js';
import { SpotlightMultiplier1789008930000 } from '../../src/migrations/1789008930000-SpotlightMultiplier.js';
import type {
  WalletReceipt,
  WalletSpendRequest,
} from '../../src/modules/commerce/wallet/wallet.port.js';
import { DatingConsumablesStore } from '../../src/modules/dating/consumables/dating-consumables.store.js';
import { LikedYouService } from '../../src/modules/dating/consumables/liked-you.service.js';
import { NoteReviewRegistry } from '../../src/modules/dating/consumables/note-review.registry.js';
import { SignalService } from '../../src/modules/dating/consumables/signal.service.js';
import { SpotlightService } from '../../src/modules/dating/consumables/spotlight.service.js';
import { SwipeStore } from '../../src/modules/dating/swipes/swipe.store.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import {
  candidateFacts,
  FakeDatingEvents,
  FakeDatingProfiles,
  FakeResolver,
  FakeSocialGraph,
  viewerFacts,
} from '../modules/dating/support/dating-fakes.js';
import { FakeScopedConfig, FakeSwipeLog } from '../modules/dating/support/swipe-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ANNA = '68686868-1111-4111-8111-000000000001';
const BEN = '68686868-2222-4222-8222-000000000002';
const CHLOE = '68686868-3333-4333-8333-000000000003';
const DEV = '68686868-4444-4444-8444-000000000004';
const NOW = new Date('2026-09-18T12:00:00.000Z');

const actorOf = (userId: string) => ({
  userId,
  entitlement: { userId, audience: 'consumer' as const, country: 'GB' },
});

class RecordingWallet {
  readonly spent: WalletSpendRequest[] = [];
  readonly released: WalletReceipt[] = [];
  async spend(request: WalletSpendRequest): Promise<WalletReceipt> {
    this.spent.push(request);
    return {
      userId: request.userId,
      kind: request.kind,
      from: 'purchase',
      available: 9,
      lotId: 'lot',
      boost: null,
      idempotencyKey: request.idempotencyKey,
    };
  }
  async release(receipt: WalletReceipt | null): Promise<void> {
    if (receipt !== null) this.released.push(receipt);
  }
  async view(): Promise<never> {
    throw new Error('unused');
  }
}

let dataSource: DataSource;
let swipes: SwipeStore;
let store: DatingConsumablesStore;
let wallet: RecordingWallet;
let profiles: FakeDatingProfiles;
let resolver: FakeResolver;
let signals: SignalService;
let likedYou: LikedYouService;
let spotlight: SpotlightService;
let config: FakeScopedConfig;

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  await new CreateDatingSwipes1789004000000().up(runner);
  await new CreateDatingConsumables1789004400000().up(runner);
  // TASK-092g · a window records the multiplier it was bought at.
  await new SpotlightMultiplier1789008930000().up(runner);
  await runner.release();
  swipes = new SwipeStore(dataSource);
  store = new DatingConsumablesStore(dataSource);
}, 120_000);

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await dataSource.query(
    'TRUNCATE dating_swipes, dating_like_signals, dating_spotlights, dating_discover_sets',
  );
  wallet = new RecordingWallet();
  profiles = new FakeDatingProfiles();
  profiles.viewer = viewerFacts({ userId: ANNA });
  for (const id of [ANNA, BEN, CHLOE, DEV]) {
    profiles.candidates.set(id, candidateFacts({ userId: id, displayName: id.slice(-1) }));
  }
  resolver = new FakeResolver();
  config = new FakeScopedConfig();
  config.unavailable = (key) => new ConfigValueUnavailableError(key);
  const assertSwipeable = { assertSwipeable: async () => undefined };
  signals = new SignalService(
    assertSwipeable as never,
    swipes,
    store,
    new FakeSwipeLog() as never,
    new FakeDatingEvents() as never,
    config as never,
    { trigger: async () => undefined } as never,
    new NoteReviewRegistry(),
    wallet,
  );
  likedYou = new LikedYouService(
    store,
    { isOn: async () => true } as never,
    resolver as never,
    config as never,
    profiles,
    new FakeSocialGraph(),
  );
  spotlight = new SpotlightService(store, swipes, config as never, wallet, profiles);
});

describe('the CHECKs', () => {
  const insert = (
    kind: string,
    text: string | null,
    anchorKind: string | null,
    anchorId: string | null,
  ) =>
    dataSource.query(
      `INSERT INTO dating_like_signals (actor_id, target_id, kind, note_text, anchor_kind, anchor_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [ANNA, BEN, kind, text, anchorKind, anchorId],
    );

  it('refuses a Note without text, text or an anchor on a SuperSwipe, and half an anchor', async () => {
    await expect(insert('note', null, null, null)).rejects.toThrow(/note_text_check/u);
    await expect(insert('superswipe', 'hi', null, null)).rejects.toThrow(/note_text_check/u);
    await expect(insert('superswipe', null, 'photo', 'm1')).rejects.toThrow(
      /anchor_note_only_check/u,
    );
    await expect(insert('note', 'hi', 'photo', null)).rejects.toThrow(/anchor_whole_check/u);
    await expect(insert('note', 'hi', 'video', 'm1')).rejects.toThrow(/anchor_kind_check/u);
    await insert('note', 'hi', 'prompt', 'p1');
  });

  it('refuses a Spotlight window that ends before it starts', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO dating_spotlights (user_id, starts_at, ends_at) VALUES ($1, $2, $2)`,
        [ANNA, NOW],
      ),
    ).rejects.toThrow(/window_check/u);
  });
});

describe('SuperSwipe and Note', () => {
  it('write the like and the signal together, and refuse a second signal with the credit back', async () => {
    const first = await signals.send(
      actorOf(ANNA),
      {
        targetId: BEN,
        signal: 'note',
        noteText: 'Hello there',
        anchor: { kind: 'photo', id: 'm1' },
      },
      NOW,
    );
    expect(first.recorded).toBe(true);
    expect(await swipes.row(ANNA, BEN)).toMatchObject({ action: 'like', undoneAt: null });
    expect(await store.signalOf(ANNA, BEN)).toMatchObject({
      kind: 'note',
      noteText: 'Hello there',
      anchor: { kind: 'photo', id: 'm1' },
    });

    await expect(
      signals.send(
        actorOf(ANNA),
        { targetId: BEN, signal: 'superswipe', noteText: null, anchor: null },
        NOW,
      ),
    ).rejects.toMatchObject({ details: { reason: 'already_liked' } });
    expect(wallet.released).toHaveLength(1);
    expect((await store.signalOf(ANNA, BEN))?.kind).toBe('note');
  });

  it('answers mutual when the target already likes the sender', async () => {
    await dataSource.query(
      `INSERT INTO dating_swipes (actor_id, target_id, action, created_at) VALUES ($1, $2, 'like', $3)`,
      [BEN, ANNA, NOW],
    );
    const result = await signals.send(
      actorOf(ANNA),
      { targetId: BEN, signal: 'superswipe', noteText: null, anchor: null },
      NOW,
    );
    expect(result.mutual).toBe(true);
  });
});

describe('Liked You — blurred vs full over real rows (the acceptance)', () => {
  beforeEach(async () => {
    const liked = async (actor: string, minutesAgo: number) =>
      dataSource.query(
        `INSERT INTO dating_swipes (actor_id, target_id, action, created_at) VALUES ($1, $2, 'like', $3)`,
        [actor, ANNA, new Date(NOW.getTime() - minutesAgo * 60_000)],
      );
    await liked(BEN, 5);
    await liked(DEV, 60);
    // Chloe SuperSwipes Anna through the real path.
    await signals.send(
      actorOf(CHLOE),
      { targetId: ANNA, signal: 'superswipe', noteText: null, anchor: null },
      new Date(NOW.getTime() - 30 * 60_000),
    );
    // Anna answered Dev already, so Dev leaves the grid.
    await dataSource.query(
      `INSERT INTO dating_swipes (actor_id, target_id, action, created_at) VALUES ($1, $2, 'pass', $3)`,
      [ANNA, DEV, NOW],
    );
  });

  it('lists the unanswered likes, the SuperSwipe first, in full with the grant', async () => {
    const page = DatingLikedYouFullPageSchema.parse(await likedYou.page(actorOf(ANNA), {}, NOW));
    expect(page.items.map((item) => [item.userId, item.signal])).toEqual([
      [CHLOE, 'superswipe'],
      [BEN, null],
    ]);
    expect(page.total).toBe(2);
  });

  it('answers the same grid blurred without it, with no identifying field', async () => {
    resolver.deny('dating.liked_you.full');
    const page = DatingLikedYouBlurredPageSchema.parse(await likedYou.page(actorOf(ANNA), {}, NOW));
    expect(page.total).toBe(2);
    expect(page.items.map((item) => item.signal)).toEqual(['superswipe', null]);
    const text = JSON.stringify(page);
    for (const id of [BEN, CHLOE, DEV]) expect(text).not.toContain(id);
  });
});

describe('Spotlight windows', () => {
  it('queue behind one another when two are used at once, and one is live at a time', async () => {
    config.set('dating.spotlight_minutes', 'global', 30);
    config.set('dating.spotlight_multiplier', 'global', 2);
    await Promise.all([spotlight.use(actorOf(ANNA), NOW), spotlight.use(actorOf(ANNA), NOW)]);

    const windows = await dataSource.query<{ starts_at: Date; ends_at: Date }[]>(
      `SELECT starts_at, ends_at FROM dating_spotlights WHERE user_id = $1 ORDER BY starts_at`,
      [ANNA],
    );
    expect(windows.map((row) => [row.starts_at.toISOString(), row.ends_at.toISOString()])).toEqual([
      ['2026-09-18T12:00:00.000Z', '2026-09-18T12:30:00.000Z'],
      ['2026-09-18T12:30:00.000Z', '2026-09-18T13:00:00.000Z'],
    ]);
    expect(await store.spotlightedAmong([ANNA, BEN], new Date('2026-09-18T12:45:00.000Z'))).toEqual(
      new Set([ANNA]),
    );
    expect(await store.spotlightedAmong([ANNA], new Date('2026-09-18T13:00:00.000Z'))).toEqual(
      new Set(),
    );
  });
});

describe('Discover sets', () => {
  it('keep the first set written for a day', async () => {
    const refreshesAt = new Date('2026-09-19T08:00:00.000Z');
    const [a, b] = await Promise.all([
      store.saveDiscoverSet(
        ANNA,
        { day: '2026-09-18', items: [{ userId: BEN, distanceKm: 1 }], refreshesAt },
        'GB',
        NOW,
      ),
      store.saveDiscoverSet(
        ANNA,
        { day: '2026-09-18', items: [{ userId: DEV, distanceKm: 2 }], refreshesAt },
        'GB',
        NOW,
      ),
    ]);
    expect(a).toEqual(b);
    expect((await store.discoverSet(ANNA, '2026-09-18'))?.items).toHaveLength(1);
    expect(await store.recentDiscoverUsers(new Date(NOW.getTime() - 1_000), null, 10)).toEqual([
      { userId: ANNA, country: 'GB' },
    ]);
    expect(await store.pruneDiscoverSetsBefore('2026-09-19')).toBe(1);
  });
});

describe('erasure', () => {
  it('removes both seats of every signal, the windows and the sets', async () => {
    await signals.send(
      actorOf(ANNA),
      { targetId: BEN, signal: 'superswipe', noteText: null, anchor: null },
      NOW,
    );
    await signals.send(
      actorOf(CHLOE),
      { targetId: ANNA, signal: 'note', noteText: 'hi', anchor: null },
      NOW,
    );
    config.set('dating.spotlight_minutes', 'global', 30);
    config.set('dating.spotlight_multiplier', 'global', 2);
    await spotlight.use(actorOf(ANNA), NOW);
    await store.saveDiscoverSet(
      ANNA,
      { day: '2026-09-18', items: [], refreshesAt: new Date('2026-09-19T08:00:00.000Z') },
      null,
      NOW,
    );
    const exported = await store.exportFor(ANNA);
    expect(JSON.stringify(exported)).toContain(BEN);
    expect(JSON.stringify(exported)).not.toContain(CHLOE);

    expect(await store.eraseFor(ANNA)).toEqual({
      dating_like_signals: 2,
      dating_spotlights: 1,
      dating_discover_sets: 1,
    });
  });
});
