/**
 * The write paths of the four table-owning services.
 *
 * They all go through TypeORM's query builder, so the fake here records the
 * *calls* rather than executing SQL: what a unit test can establish is that an
 * upsert is an upsert and not a read-then-write, that a read receipt is scoped
 * by user id, and that the conflict target is the primary key. That the SQL is
 * accepted by PostgreSQL is asserted in
 * `test/integration/notification.integration.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import { InboxService } from '../../../src/modules/notification/inbox.service.js';
import { PreferencesService } from '../../../src/modules/notification/preferences.service.js';
import { SuppressionService } from '../../../src/modules/notification/suppression.service.js';
import { addressHash } from '../../../src/modules/notification/address.js';
import type { InboxItemRow } from '../../../src/modules/notification/entities/inbox-item.entity.js';

/** One recorded query-builder chain. */
interface Recorded {
  kind: 'insert' | 'update' | 'delete';
  values?: unknown;
  set?: unknown;
  where?: [string, Record<string, unknown>?];
  andWhere?: [string, Record<string, unknown>?][];
  orUpdate?: [string[], string[]];
  orIgnore?: boolean;
  order?: [string, string][];
  take?: number;
}

/**
 * A repository whose query builder records what it was asked to do.
 *
 * Deliberately not a SQL emulator: what is worth asserting is the *shape* of the
 * call — `orIgnore` present, a `user_id` in the `where`, the right conflict
 * target — and a fake that executed SQL would be a second, worse PostgreSQL.
 */
class FakeRepository<T> {
  readonly recorded: Recorded[] = [];
  rows: T[] = [];
  affected = 1;
  counted = 0;

  createQueryBuilder(_alias?: string): unknown {
    const entry: Recorded = { kind: 'insert', andWhere: [], order: [] };
    const builder = {
      insert: () => {
        entry.kind = 'insert';
        return builder;
      },
      update: () => {
        entry.kind = 'update';
        return builder;
      },
      delete: () => {
        entry.kind = 'delete';
        return builder;
      },
      into: () => builder,
      values: (values: unknown) => {
        entry.values = values;
        return builder;
      },
      set: (values: unknown) => {
        entry.set = values;
        return builder;
      },
      where: (clause: string, parameters?: Record<string, unknown>) => {
        entry.where = [clause, parameters];
        return builder;
      },
      andWhere: (clause: string, parameters?: Record<string, unknown>) => {
        entry.andWhere?.push([clause, parameters]);
        return builder;
      },
      orderBy: (column: string, direction: string) => {
        entry.order?.push([column, direction]);
        return builder;
      },
      addOrderBy: (column: string, direction: string) => {
        entry.order?.push([column, direction]);
        return builder;
      },
      take: (limit: number) => {
        entry.take = limit;
        return builder;
      },
      orUpdate: (columns: string[], conflict: string[]) => {
        entry.orUpdate = [columns, conflict];
        return builder;
      },
      orIgnore: () => {
        entry.orIgnore = true;
        return builder;
      },
      execute: async () => {
        this.recorded.push(entry);
        return { affected: this.affected };
      },
      getMany: async () => {
        this.recorded.push(entry);
        return this.rows;
      },
    };
    return builder;
  }

  async count(): Promise<number> {
    return this.counted;
  }

  async find(): Promise<T[]> {
    return this.rows;
  }

  async findOne(): Promise<T | null> {
    return this.rows[0] ?? null;
  }

  async delete(criteria: unknown): Promise<{ affected: number }> {
    this.recorded.push({ kind: 'delete', values: criteria });
    return { affected: this.affected };
  }

  only(): Recorded {
    if (this.recorded.length !== 1) {
      throw new Error(`expected exactly one recorded call, got ${this.recorded.length}`);
    }
    return this.recorded[0] as Recorded;
  }
}

/*
 * ---------------------------------------------------------------------------
 * InboxService
 * ---------------------------------------------------------------------------
 */

function inboxRow(overrides: Partial<InboxItemRow> = {}): InboxItemRow {
  return {
    id: 'i1',
    userId: 'u1',
    templateKey: 'account.registration',
    category: 'account',
    title: 'Welcome',
    body: 'Hi',
    linkWeb: null,
    linkApp: null,
    notificationId: 'n1',
    readAt: null,
    createdAt: new Date('2026-09-07T10:00:00.000Z'),
    ...overrides,
  } as InboxItemRow;
}

describe('InboxService.deliver', () => {
  it('inserts, and ignores a conflict rather than raising one', async () => {
    // `(notification_id, user_id)` is unique, so a redelivered BullMQ job writes
    // nothing the second time — the one channel where a duplicate is
    // permanently visible.
    const repository = new FakeRepository<InboxItemRow>();
    await new InboxService(repository as never).deliver({
      notificationId: 'n1',
      userId: 'u1',
      templateKey: 'account.registration',
      category: 'account',
      title: 'Welcome',
      body: 'Hi',
      linkWeb: 'https://jeiger.com/x',
      linkApp: 'jeiger://x',
    });

    const call = repository.only();
    expect(call.kind).toBe('insert');
    expect(call.orIgnore).toBe(true);
    expect(call.values).toMatchObject({
      notificationId: 'n1',
      userId: 'u1',
      linkWeb: 'https://jeiger.com/x',
      linkApp: 'jeiger://x',
    });
  });
});

describe('InboxService.list', () => {
  it('reads newest first, scoped to the caller, with a stable tie-break', async () => {
    const repository = new FakeRepository<InboxItemRow>();
    repository.rows = [inboxRow()];
    repository.counted = 3;

    const page = await new InboxService(repository as never).list('u1', 20);

    const call = repository.only();
    expect(call.where?.[0]).toContain('user_id');
    expect(call.where?.[1]).toEqual({ userId: 'u1' });
    // `created_at DESC` then `id DESC`: two items in the same millisecond must
    // not swap places between pages.
    expect(call.order).toEqual([
      ['item.created_at', 'DESC'],
      ['item.id', 'DESC'],
    ]);
    expect(page.unread).toBe(3);
  });

  it('applies the keyset cursor as a strict inequality', async () => {
    const repository = new FakeRepository<InboxItemRow>();
    repository.rows = [];

    await new InboxService(repository as never).list(
      'u1',
      20,
      new Date('2026-09-07T10:00:00.000Z'),
    );

    expect(repository.only().andWhere?.[0]?.[0]).toContain('created_at < :before');
  });

  it('offers a cursor only when the page was full', async () => {
    const full = new FakeRepository<InboxItemRow>();
    full.rows = [inboxRow(), inboxRow({ id: 'i2' })];
    expect((await new InboxService(full as never).list('u1', 2)).nextCursor).toBe(
      '2026-09-07T10:00:00.000Z',
    );

    const partial = new FakeRepository<InboxItemRow>();
    partial.rows = [inboxRow()];
    expect((await new InboxService(partial as never).list('u1', 2)).nextCursor).toBeNull();
  });

  it('serialises the row as the contract shape', async () => {
    const repository = new FakeRepository<InboxItemRow>();
    repository.rows = [inboxRow({ readAt: new Date('2026-09-07T11:00:00.000Z') })];

    const [item] = (await new InboxService(repository as never).list('u1', 20)).items;

    expect(item).toEqual({
      id: 'i1',
      templateKey: 'account.registration',
      category: 'account',
      title: 'Welcome',
      body: 'Hi',
      linkWeb: null,
      linkApp: null,
      createdAt: '2026-09-07T10:00:00.000Z',
      readAt: '2026-09-07T11:00:00.000Z',
    });
  });
});

describe('InboxService.markRead', () => {
  it('matches on the id, the user and unread — all three', async () => {
    const repository = new FakeRepository<InboxItemRow>();
    const marked = await new InboxService(repository as never).markRead(
      'u1',
      'i1',
      new Date('2026-09-07T11:00:00.000Z'),
    );

    expect(marked).toBe(true);
    const call = repository.only();
    expect(call.kind).toBe('update');
    // Scoped by user id, so a caller cannot mark another user's item read by
    // guessing a uuid; and by `read_at IS NULL`, so a second call is a 404.
    expect(call.where?.[0]).toBe('id = :id AND user_id = :userId AND read_at IS NULL');
    expect(call.where?.[1]).toEqual({ id: 'i1', userId: 'u1' });
    expect(call.set).toEqual({ readAt: new Date('2026-09-07T11:00:00.000Z') });
  });

  it('reports false when nothing matched', async () => {
    const repository = new FakeRepository<InboxItemRow>();
    repository.affected = 0;
    expect(await new InboxService(repository as never).markRead('u1', 'i1')).toBe(false);
  });

  it('marks everything unread read and reports the count', async () => {
    const repository = new FakeRepository<InboxItemRow>();
    repository.affected = 7;
    expect(await new InboxService(repository as never).markAllRead('u1')).toBe(7);
    expect(repository.only().where?.[0]).toBe('user_id = :userId AND read_at IS NULL');
  });
});

describe('InboxService.purgeReadBefore', () => {
  it('deletes only *read* items', async () => {
    // An unread notification is something the user has not seen; expiring it
    // would make the product forget to tell them something.
    const repository = new FakeRepository<InboxItemRow>();
    repository.affected = 5;

    expect(
      await new InboxService(repository as never).purgeReadBefore(new Date('2025-09-07')),
    ).toBe(5);
    expect(Object.keys(repository.only().values as object)).toEqual(['readAt']);
  });
});

/*
 * ---------------------------------------------------------------------------
 * PreferencesService writes
 * ---------------------------------------------------------------------------
 */

describe('PreferencesService.set', () => {
  it('upserts on the primary key rather than reading then writing', async () => {
    // Two devices saving the preference screen at once must not lose one of the
    // changes.
    const repository = new FakeRepository<never>();
    await new PreferencesService(repository as never).set('u1', {
      category: 'dating',
      email: false,
      sms: true,
      push: true,
      inbox: true,
      marketingOptIn: false,
    });

    const call = repository.only();
    expect(call.orUpdate?.[1]).toEqual(['user_id', 'category']);
    expect(call.orUpdate?.[0]).toContain('marketing_opt_in');
    expect(call.values).toMatchObject({ userId: 'u1', category: 'dating', email: false });
  });

  it('sets `updated_at` explicitly, because the query builder does not', async () => {
    const repository = new FakeRepository<never>();
    await new PreferencesService(repository as never).set('u1', {
      category: 'dating',
      email: true,
      sms: true,
      push: true,
      inbox: true,
      marketingOptIn: false,
    });
    expect((repository.only().values as { updatedAt?: Date }).updatedAt).toBeInstanceOf(Date);
  });
});

describe('PreferencesService.optOutOfChannel', () => {
  it('switches the channel off in every family and withdraws marketing consent', async () => {
    // Leaving the flag set would mean that the day the channel is switched back
    // on, marketing resumes without anyone opting in again.
    const repository = new FakeRepository<never>();
    await new PreferencesService(repository as never).optOutOfChannel('u1', 'email');

    const rows = repository.only().values as {
      category: string;
      email: boolean;
      sms: boolean;
      marketingOptIn: boolean;
    }[];

    // One row per family, P90d's `marketing` included.
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      expect(row.email).toBe(false);
      expect(row.marketingOptIn).toBe(false);
      // The other channels are untouched.
      expect(row.sms).toBe(true);
    }
  });

  it('removes every row for a set of users, for the erasure sweep', async () => {
    const repository = new FakeRepository<never>();
    repository.affected = 12;
    expect(await new PreferencesService(repository as never).removeForUsers(['u1', 'u2'])).toBe(12);
    expect(await new PreferencesService(repository as never).removeForUsers([])).toBe(0);
  });
});

/*
 * ---------------------------------------------------------------------------
 * SuppressionService writes
 * ---------------------------------------------------------------------------
 */

describe('SuppressionService.suppress', () => {
  it('hashes the address and upserts on (channel, address_hash)', async () => {
    const repository = new FakeRepository<never>();
    await new SuppressionService(repository as never).suppress({
      channel: 'email',
      address: 'Ada@Example.org',
      reason: 'bounce',
    });

    const call = repository.only();
    expect(call.values).toMatchObject({
      channel: 'email',
      addressHash: addressHash('email', 'ada@example.org'),
      reason: 'bounce',
      expiresAt: null,
    });
    // An upsert, because a soft bounce that later becomes a complaint has to be
    // able to escalate.
    expect(call.orUpdate?.[1]).toEqual(['channel', 'address_hash']);
    expect(call.orUpdate?.[0]).toContain('expires_at');
  });

  it('stores a lapse date for a soft bounce', async () => {
    const repository = new FakeRepository<never>();
    const expiresAt = new Date('2026-10-07T00:00:00.000Z');
    await new SuppressionService(repository as never).suppress({
      channel: 'email',
      address: 'a@b.c',
      reason: 'bounce',
      expiresAt,
    });
    expect((repository.only().values as { expiresAt: Date }).expiresAt).toBe(expiresAt);
  });

  it('suppresses by hash, which is the only shape the unsubscribe flow has', async () => {
    // The token carries the hash and never the address — so the link in a mail
    // provider's logs is not an email address in a mail provider's logs.
    const repository = new FakeRepository<never>();
    await new SuppressionService(repository as never).suppressHash(
      'email',
      'f'.repeat(64),
      'unsubscribe',
      'dating.profile_activity',
    );

    expect(repository.only().values).toMatchObject({
      addressHash: 'f'.repeat(64),
      reason: 'unsubscribe',
      sourceTemplateKey: 'dating.profile_activity',
      expiresAt: null,
    });
  });

  it('releases an entry an operator has cleared', async () => {
    const repository = new FakeRepository<never>();
    expect(await new SuppressionService(repository as never).release('email', 'a@b.c')).toBe(true);
    expect(repository.only().values).toEqual({
      channel: 'email',
      addressHash: addressHash('email', 'a@b.c'),
    });
  });

  it('purges only lapsed entries, never a permanent one', async () => {
    const repository = new FakeRepository<never>();
    repository.affected = 3;
    expect(await new SuppressionService(repository as never).purgeExpired(new Date())).toBe(3);
    expect(Object.keys(repository.only().values as object)).toEqual(['expiresAt']);
  });

  it('counts the permanent entries for the ops dashboard', async () => {
    const repository = new FakeRepository<never>();
    repository.counted = 9;
    expect(await new SuppressionService(repository as never).countPermanent()).toBe(9);
  });
});
