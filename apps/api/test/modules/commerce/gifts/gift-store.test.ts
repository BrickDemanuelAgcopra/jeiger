/**
 * `GiftStore` (P76 · ADR-084) over a recording stand-in for TypeORM. The SQL
 * itself runs against PostgreSQL in `gifts.integration.test.ts`; what this
 * holds is the store's own logic around it — which filters a list adds, that
 * a patch drops `undefined` and writes a breakage amount as a string (a
 * `bigint` column), that nothing is written for an empty patch, that a sealed
 * contact is split into its envelope and index, and how a count or a totals
 * row with nothing in it reads.
 */

import { describe, expect, it } from 'vitest';

import { GiftStore } from '../../../../src/modules/commerce/gifts/gift.store.js';
import { AT, BUSINESS, FRIEND, GIFT, PRODUCT, SENDER, giftRow } from './gift-fakes.js';

interface Call {
  readonly op: string;
  readonly args: unknown[];
}

/** One recorder shared by every builder, repository and manager it hands out. */
class Recorder {
  readonly calls: Call[] = [];
  /** What each `query(sql)` answers, matched by a fragment of its SQL. */
  readonly answers: [RegExp, unknown][] = [];
  one: unknown = null;
  many: unknown[] = [];
  count = 0;

  private push(op: string, args: unknown[]): void {
    this.calls.push({ op, args });
  }

  builder(): Record<string, (...args: unknown[]) => unknown> {
    const chain: Record<string, (...args: unknown[]) => unknown> = {};
    for (const op of ['setLock', 'where', 'andWhere', 'orderBy', 'skip', 'take', 'update', 'set']) {
      chain[op] = (...args: unknown[]) => {
        this.push(op, args);
        return chain;
      };
    }
    chain['execute'] = async () => this.push('execute', []);
    chain['getOne'] = async () => this.one;
    chain['getMany'] = async () => this.many;
    chain['getManyAndCount'] = async () => [this.many, this.count];
    return chain;
  }

  repository() {
    return {
      createQueryBuilder: (alias?: string) => {
        this.push('createQueryBuilder', [alias]);
        return this.builder();
      },
      findOneBy: async (where: unknown) => {
        this.push('findOneBy', [where]);
        return this.one;
      },
      findOneByOrFail: async (where: unknown) => {
        this.push('findOneByOrFail', [where]);
        return this.one;
      },
      find: async (options: unknown) => {
        this.push('find', [options]);
        return this.many;
      },
      insert: async (values: unknown) => {
        this.push('insert', [values]);
        return { identifiers: [{ id: GIFT }] };
      },
    };
  }

  async query(sql: string, params: unknown[] = []): Promise<unknown> {
    this.push('query', [sql, params]);
    return this.answers.find(([pattern]) => pattern.test(sql))?.[1] ?? [];
  }

  manager() {
    return {
      getRepository: () => this.repository(),
      query: (sql: string, params?: unknown[]) => this.query(sql, params),
    };
  }

  ops(op: string): unknown[][] {
    return this.calls.filter((call) => call.op === op).map((call) => call.args);
  }
}

function store() {
  const recorder = new Recorder();
  const manager = recorder.manager();
  const dataSource = {
    manager,
    getRepository: () => recorder.repository(),
    query: (sql: string, params?: unknown[]) => recorder.query(sql, params),
    transaction: async <T>(work: (m: unknown) => Promise<T>) => work(manager),
  };
  return { store: new GiftStore(dataSource as never), recorder, manager: manager as never };
}

describe('GiftStore — counts and locks', () => {
  it('takes the sender’s advisory lock and reads counts as numbers, zero when empty', async () => {
    const { store: gifts, recorder, manager } = store();
    await gifts.lockSender(manager, SENDER);
    expect(recorder.ops('query')[0]?.[1]).toEqual([SENDER]);

    expect(await gifts.countSentSince(manager, SENDER, AT)).toBe(0);
    expect(await gifts.countOpen(manager, SENDER)).toBe(0);
    recorder.answers.push([/created_at >= \$2/u, [{ n: '3' }]], [/IN \('active'/u, [{ n: '2' }]]);
    expect(await gifts.countSentSince(manager, SENDER, AT)).toBe(3);
    expect(await gifts.countOpen(manager, SENDER)).toBe(2);
  });

  it('runs a unit of work in a transaction', async () => {
    const { store: gifts } = store();
    expect(await gifts.transaction(async () => 'done')).toBe('done');
  });
});

describe('GiftStore.insert', () => {
  const base = {
    productId: PRODUCT,
    businessId: BUSINESS,
    productName: 'Cake',
    businessName: 'Bakery',
    senderId: SENDER,
    recipientKind: 'email' as const,
    recipientUserId: null,
    recipientEmail: { envelope: Buffer.from('sealed'), index: 'idx' },
    recipientPhone: null,
    collectionId: null,
    collectionItemId: null,
    currency: 'GBP' as const,
    region: 'GB',
    price: 2500,
    giftFee: 150,
    commission: 250,
    commissionFeeScheduleId: null,
  };

  it('writes the terms as strings, splits a sealed contact, and logs the purchase', async () => {
    const { store: gifts, recorder, manager } = store();
    recorder.one = giftRow({ status: 'pending' });

    const row = await gifts.insert(manager, base);

    expect(row.status).toBe('pending');
    expect(recorder.ops('insert')[0]?.[0]).toMatchObject({
      recipientEmailEncrypted: Buffer.from('sealed'),
      recipientEmailIndex: 'idx',
      recipientPhoneEncrypted: null,
      recipientPhoneIndex: null,
      priceAmount: '2500',
      giftFeeAmount: '150',
      commissionAmount: '250',
      status: 'pending',
    });
    expect(recorder.ops('insert')[1]?.[0]).toMatchObject({
      giftId: GIFT,
      fromStatus: null,
      toStatus: 'pending',
      actorType: 'user',
      actorId: SENDER,
      reason: 'purchase',
    });
  });

  it('splits a sealed number the same way', async () => {
    const { store: gifts, recorder, manager } = store();
    await gifts.insert(manager, {
      ...base,
      recipientKind: 'phone',
      recipientEmail: null,
      recipientPhone: { envelope: Buffer.from('p'), index: 'pidx' },
    });
    expect(recorder.ops('insert')[0]?.[0]).toMatchObject({
      recipientEmailEncrypted: null,
      recipientPhoneIndex: 'pidx',
    });
  });
});

describe('GiftStore — reads', () => {
  it('finds by id with or without a manager, and locks by id, charge and code hash', async () => {
    const { store: gifts, recorder, manager } = store();
    recorder.one = giftRow();

    expect(await gifts.findById(GIFT)).toMatchObject({ id: GIFT });
    expect(await gifts.findById(GIFT, manager)).toMatchObject({ id: GIFT });
    await gifts.findForUpdate(manager, GIFT);
    await gifts.findByTransactionForUpdate(manager, 'txn');
    await gifts.findByCodeHashForUpdate(manager, 'hash');

    expect(recorder.ops('setLock')).toEqual([
      ['pessimistic_write'],
      ['pessimistic_write'],
      ['pessimistic_write'],
    ]);
    expect(recorder.ops('where').map((args) => args[1])).toEqual([
      { id: GIFT },
      { transactionId: 'txn' },
      { hash: 'hash' },
    ]);
  });

  it('reads the sealed contact, null when the row is gone', async () => {
    const { store: gifts, recorder, manager } = store();
    expect(await gifts.contactOf(GIFT)).toEqual({ email: null, phone: null });
    recorder.answers.push([
      /recipient_email_encrypted/u,
      [{ email: Buffer.from('e'), phone: null }],
    ]);
    expect(await gifts.contactOf(GIFT, manager)).toEqual({ email: Buffer.from('e'), phone: null });
  });

  it('lists sent and received gifts and a gift’s transitions', async () => {
    const { store: gifts, recorder } = store();
    recorder.many = [giftRow()];
    expect(await gifts.listSent(SENDER, 10)).toHaveLength(1);
    expect(await gifts.listReceived(FRIEND, 10)).toHaveLength(1);
    expect(await gifts.transitionsOf(GIFT)).toHaveLength(1);
    expect(await gifts.involving(SENDER)).toHaveLength(1);
    expect(recorder.ops('find')[0]?.[0]).toMatchObject({ where: { senderId: SENDER }, take: 10 });
  });

  it('filters a business’s list by status only when asked', async () => {
    const { store: gifts, recorder } = store();
    recorder.count = 4;

    expect(await gifts.listForBusiness({ businessId: BUSINESS, limit: 5, offset: 0 })).toEqual({
      items: [],
      total: 4,
    });
    const without = recorder.ops('andWhere').length;
    await gifts.listForBusiness({ businessId: BUSINESS, status: 'active', limit: 5, offset: 0 });
    expect(recorder.ops('andWhere').length - without).toBe(2);
    expect(recorder.ops('andWhere').at(-1)).toEqual([
      'gift.status = :status',
      { status: 'active' },
    ]);
  });

  it('builds the console’s filters into both the page and the totals, and reads totals as numbers', async () => {
    const { store: gifts, recorder } = store();
    recorder.answers.push([
      /GROUP BY currency/u,
      [{ currency: 'GBP', gmv: '2650', breakage: '0', count: '1' }],
    ]);

    const all = await gifts.listAll({ limit: 10, offset: 0 });
    expect(all.totals).toEqual([{ currency: 'GBP', gmv: 2650, breakage: 0, count: 1 }]);
    const [unfiltered] = recorder.ops('query').at(-1) as [string, unknown[]];
    expect(unfiltered).not.toMatch(/FROM gifts\s+WHERE/u);

    await gifts.listAll({ status: 'expired', businessId: BUSINESS, limit: 10, offset: 0 });
    const [sql, params] = recorder.ops('query').at(-1) as [string, unknown[]];
    expect(sql).toContain('WHERE status = $1 AND business_id = $2');
    expect(params).toEqual(['expired', BUSINESS]);
  });

  it('answers the ids due for expiry', async () => {
    const { store: gifts, recorder } = store();
    recorder.answers.push([/expires_at <= \$1/u, [{ id: GIFT }]]);
    expect(await gifts.dueForExpiry(AT, 5)).toEqual([GIFT]);
  });
});

describe('GiftStore — writes', () => {
  it('cites a charge only on a gift that has none', async () => {
    const { store: gifts, recorder } = store();
    await gifts.attachTransaction(GIFT, 'txn');
    expect(recorder.ops('set')).toEqual([[{ transactionId: 'txn' }]]);
    expect(recorder.ops('where')[0]?.[0]).toContain('transaction_id IS NULL');
  });

  it('writes a transition as a patch plus a log row', async () => {
    const { store: gifts, recorder, manager } = store();

    await gifts.transition(
      manager,
      giftRow(),
      'expired',
      { type: 'system', id: null },
      'breakage_retain',
      {
        breakageAmount: 2650,
        closedAt: AT,
        codeIssuedAt: undefined,
      },
    );

    expect(recorder.ops('set')).toEqual([
      [{ breakageAmount: '2650', closedAt: AT, status: 'expired' }],
    ]);
    expect(recorder.ops('insert')[0]?.[0]).toMatchObject({
      fromStatus: 'active',
      toStatus: 'expired',
      actorType: 'system',
      actorId: null,
      reason: 'breakage_retain',
    });
  });

  it('writes nothing for an empty patch', async () => {
    const { store: gifts, recorder, manager } = store();
    await gifts.patch(manager, GIFT, { redeemedBy: undefined });
    expect(recorder.ops('execute')).toHaveLength(0);
  });

  it('detaches a person from both ends and counts what changed, zero when nothing did', async () => {
    const { store: gifts, recorder } = store();
    expect(await gifts.detach(SENDER)).toEqual({ sent: 0, received: 0 });

    recorder.answers.push(
      [/sender_id = NULL/u, [{ n: '2' }]],
      [/recipient_user_id = NULL/u, [{ n: '1' }]],
    );
    expect(await gifts.detach(SENDER)).toEqual({ sent: 2, received: 1 });
    expect(recorder.ops('query').at(-1)?.[0]).toContain(
      'UPDATE gift_transitions SET actor_id = NULL',
    );
  });
});
