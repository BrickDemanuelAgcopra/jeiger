/**
 * SuperSwipe and Notes (P68 · `DATE-5`; ADR-076 §6).
 *
 * The order the service promises: the like's own checks, the Note's text and
 * review, the credit before the transaction, the like and its signal under
 * both locks, and — only after commit — the log, `dating.swiped {action:
 * 'like', signal}` and the SuperSwipe notice. Every path where nothing was
 * written hands the credit back.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { DatingLikeSignal, DatingNoteAnchor } from '@jeiger/contracts';

import {
  WalletRefusedError,
  type WalletReceipt,
  type WalletSpendRequest,
} from '../../../src/modules/commerce/wallet/wallet.port.js';
import { NoteReviewRegistry } from '../../../src/modules/dating/consumables/note-review.registry.js';
import { SignalService } from '../../../src/modules/dating/consumables/signal.service.js';
import type { StoredSignal } from '../../../src/modules/dating/consumables/dating-consumables.store.js';
import { DatingRejectedError, targetNotFound } from '../../../src/modules/dating/dating-errors.js';
import { ALICE, FakeDatingEvents, NOW, VIEWER } from './support/dating-fakes.js';
import { FakeScopedConfig, FakeSwipeLog, FakeSwipeStore } from './support/swipe-fakes.js';

const actor = {
  userId: VIEWER,
  entitlement: { userId: VIEWER, audience: 'consumer' as const, country: 'GB' },
};

class FakeSignals {
  readonly rows = new Map<string, StoredSignal>();

  async signalOf(actorId: string, targetId: string): Promise<StoredSignal | null> {
    return this.rows.get(`${actorId}:${targetId}`) ?? null;
  }

  async insertSignal(
    _manager: unknown,
    input: {
      actorId: string;
      targetId: string;
      kind: DatingLikeSignal;
      noteText: string | null;
      anchor: DatingNoteAnchor | null;
      at: Date;
    },
  ): Promise<void> {
    this.rows.set(`${input.actorId}:${input.targetId}`, {
      kind: input.kind,
      noteText: input.noteText,
      anchor: input.anchor,
      createdAt: input.at,
    });
  }
}

class FakeWallet {
  readonly spent: WalletSpendRequest[] = [];
  readonly released: WalletReceipt[] = [];
  refuse: WalletRefusedError | null = null;

  async spend(request: WalletSpendRequest): Promise<WalletReceipt> {
    if (this.refuse !== null) throw this.refuse;
    this.spent.push(request);
    return {
      userId: request.userId,
      kind: request.kind,
      from: 'grant',
      available: 2,
      lotId: 'lot-1',
      boost: null,
      idempotencyKey: request.idempotencyKey,
    };
  }

  async release(receipt: WalletReceipt | null): Promise<void> {
    if (receipt !== null) this.released.push(receipt);
  }

  async view(): Promise<never> {
    throw new Error('not used by the dating services');
  }
}

class FakeNotifications {
  readonly triggered: { templateKey: string; recipients: unknown; idempotencyKey: string }[] = [];
  async trigger(request: {
    templateKey: string;
    recipients: unknown;
    idempotencyKey: string;
  }): Promise<void> {
    this.triggered.push(request);
  }
}

let swipeStore: FakeSwipeStore;
let signals: FakeSignals;
let log: FakeSwipeLog;
let events: FakeDatingEvents;
let wallet: FakeWallet;
let notifications: FakeNotifications;
let reviews: NoteReviewRegistry;
let swipeable: Error | null;
let service: SignalService;

beforeEach(() => {
  swipeStore = new FakeSwipeStore();
  signals = new FakeSignals();
  log = new FakeSwipeLog();
  events = new FakeDatingEvents();
  wallet = new FakeWallet();
  notifications = new FakeNotifications();
  reviews = new NoteReviewRegistry();
  swipeable = null;
  const swipes = {
    assertSwipeable: async () => {
      if (swipeable !== null) throw swipeable;
    },
  };
  service = new SignalService(
    swipes as never,
    swipeStore as never,
    signals as never,
    log as never,
    events as never,
    new FakeScopedConfig() as never,
    notifications as never,
    reviews,
    wallet,
  );
});

const superswipe = { targetId: ALICE, signal: 'superswipe' as const, noteText: null, anchor: null };
const note = (text: string) => ({
  targetId: ALICE,
  signal: 'note' as const,
  noteText: text,
  anchor: { kind: 'photo' as const, id: 'm1' },
});

describe('a SuperSwipe', () => {
  it('writes the like and its signal, spends a SuperSwipe and no daily like, and tells the target after commit', async () => {
    const result = await service.send(actor, superswipe, NOW);

    expect(result).toMatchObject({
      targetId: ALICE,
      signal: 'superswipe',
      recorded: true,
      mutual: false,
      spent: { kind: 'superswipe', from: 'grant', available: 2 },
    });
    expect(await swipeStore.row(VIEWER, ALICE)).toMatchObject({ action: 'like' });
    expect(signals.rows.get(`${VIEWER}:${ALICE}`)?.kind).toBe('superswipe');
    expect(wallet.spent.map((request) => request.kind)).toEqual(['superswipe']);
    expect(swipeStore.locks).toEqual([
      `actor:${VIEWER}`,
      `pair:${[VIEWER, ALICE].toSorted().join(':')}`,
    ]);
    expect(log.entries.map((entry) => entry.kind)).toEqual(['superswipe']);
    expect(events.swipes).toEqual([
      { actorId: VIEWER, targetId: ALICE, action: 'like', mutual: false, signal: 'superswipe' },
    ]);
    expect(notifications.triggered).toEqual([
      expect.objectContaining({
        templateKey: 'dating.superswipe_received',
        recipients: [{ userId: ALICE }],
      }),
    ]);
  });

  it('reports mutual when the target already likes the sender — P67 then matches on the event', async () => {
    swipeStore.seed({
      actorId: ALICE,
      targetId: VIEWER,
      action: 'like',
      createdAt: NOW,
      undoneAt: null,
    });
    const result = await service.send(actor, superswipe, NOW);
    expect(result.mutual).toBe(true);
    expect(events.swipes[0]).toMatchObject({ action: 'like', mutual: true });
  });

  it('is idempotent: the same signal twice spends nothing the second time', async () => {
    await service.send(actor, superswipe, NOW);
    const again = await service.send(actor, superswipe, new Date(NOW.getTime() + 1_000));
    expect(again).toMatchObject({ recorded: false, spent: null });
    expect(wallet.released).toHaveLength(1);
    expect(notifications.triggered).toHaveLength(1);
  });

  it('refuses a pair already liked plainly or passed, handing the credit back', async () => {
    swipeStore.seed({
      actorId: VIEWER,
      targetId: ALICE,
      action: 'like',
      createdAt: NOW,
      undoneAt: null,
    });
    await expect(service.send(actor, superswipe, NOW)).rejects.toMatchObject({
      details: { reason: 'already_liked' },
    });
    swipeStore.seed({
      actorId: VIEWER,
      targetId: ALICE,
      action: 'pass',
      createdAt: NOW,
      undoneAt: null,
    });
    await expect(service.send(actor, superswipe, NOW)).rejects.toMatchObject({
      details: { reason: 'already_swiped' },
    });
    expect(wallet.released).toHaveLength(2);
    expect(events.swipes).toEqual([]);
  });

  it('writes over a backtracked pass', async () => {
    swipeStore.seed({
      actorId: VIEWER,
      targetId: ALICE,
      action: 'pass',
      createdAt: NOW,
      undoneAt: new Date(NOW.getTime() + 1),
    });
    expect((await service.send(actor, superswipe, NOW)).recorded).toBe(true);
  });

  it('refuses what a like refuses, before spending anything', async () => {
    swipeable = targetNotFound();
    await expect(service.send(actor, superswipe, NOW)).rejects.toBe(swipeable);
    expect(wallet.spent).toEqual([]);
  });

  it('turns an empty wallet into the quota refusal and a pipeline denial into its reason', async () => {
    wallet.refuse = new WalletRefusedError({
      kind: 'insufficient',
      resetsAt: '2026-09-21T00:00:00.000Z',
    });
    await expect(service.send(actor, superswipe, NOW)).rejects.toMatchObject({
      reason: 'quota',
      details: {
        reason: 'quota',
        kind: 'superswipe',
        purchasable: true,
        resetsAt: '2026-09-21T00:00:00.000Z',
      },
    });
    wallet.refuse = new WalletRefusedError({ kind: 'denied', reason: 'geo' });
    await expect(service.send(actor, superswipe, NOW)).rejects.toMatchObject({
      reason: 'capability',
      details: { reason: 'geo' },
    });
    expect(swipeStore.rows.size).toBe(0);
  });

  it('hands the credit back when the write fails', async () => {
    swipeStore.failWrites = true;
    await expect(service.send(actor, superswipe, NOW)).rejects.toThrow('postgres is down');
    expect(wallet.released).toHaveLength(1);
    expect(log.entries).toEqual([]);
  });
});

describe('a Note', () => {
  it('stores its text and anchor, spends a Note and sends no notice', async () => {
    const result = await service.send(actor, note('Great hiking photo'), NOW);
    expect(result).toMatchObject({ signal: 'note', recorded: true, spent: { kind: 'note' } });
    expect(signals.rows.get(`${VIEWER}:${ALICE}`)).toMatchObject({
      kind: 'note',
      noteText: 'Great hiking photo',
      anchor: { kind: 'photo', id: 'm1' },
    });
    expect(notifications.triggered).toEqual([]);
  });

  it('refuses a Note over messaging.note_max_length (150) before spending', async () => {
    const refused = await service
      .send(actor, note('x'.repeat(151)), NOW)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DatingRejectedError);
    expect((refused as DatingRejectedError).details).toMatchObject({
      fieldErrors: [{ field: 'text', code: 'too_long' }],
    });
    expect(wallet.spent).toEqual([]);
    // 150 exactly is allowed — the limit counts characters, not UTF-16 units.
    expect((await service.send(actor, note('é'.repeat(150)), NOW)).recorded).toBe(true);
  });

  it('passes the review hook: a block or a required edit refuses before spending, a warning does not', async () => {
    reviews.register({
      name: 'rbys',
      review: async (input) =>
        input.text.includes('blocked')
          ? { outcome: 'block', message: 'Not this.' }
          : input.text.includes('edit')
            ? { outcome: 'require_edit' }
            : { outcome: 'warn', message: 'Be kind.' },
    });
    await expect(service.send(actor, note('blocked words'), NOW)).rejects.toMatchObject({
      details: { reason: 'note_blocked' },
    });
    await expect(service.send(actor, note('please edit'), NOW)).rejects.toMatchObject({
      details: { reason: 'note_requires_edit' },
    });
    expect(wallet.spent).toEqual([]);
    expect((await service.send(actor, note('hello'), NOW)).recorded).toBe(true);
  });
});

describe('NoteReviewRegistry', () => {
  it('allows with nothing registered, takes the strictest answer, and refuses when a contributor throws', async () => {
    const registry = new NoteReviewRegistry();
    const input = { senderId: VIEWER, targetId: ALICE, text: 'hi', anchorKind: null };
    expect(await registry.review(input)).toEqual({ outcome: 'allow' });

    registry.register({ name: 'a', review: async () => ({ outcome: 'warn' }) });
    registry.register({ name: 'b', review: async () => ({ outcome: 'require_edit' }) });
    expect((await registry.review(input)).outcome).toBe('require_edit');

    registry.register({
      name: 'c',
      review: async () => {
        throw new Error('model down');
      },
    });
    expect((await registry.review(input)).outcome).toBe('block');
    expect(() =>
      registry.register({ name: 'a', review: async () => ({ outcome: 'allow' }) }),
    ).toThrow();
  });
});
