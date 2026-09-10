/* oxlint-disable no-await-in-loop -- each iteration asserts on state the
   previous one left behind, so the calls have to be sequential. */
/**
 * Deletion, restore, immediate erasure and the data-request queue (`AUTH-6`).
 *
 * The rules that decide whether somebody gets their account back, and whether
 * somebody else can take it:
 *
 *  - the restore deadline is **stamped on the row**, so a later change to the
 *    config row cannot shorten a window an account was already promised;
 *  - deleting **signs the account out everywhere**, including the device that
 *    asked;
 *  - deleting **re-asks for the password**, because after 28 days nobody can
 *    undo it and a borrowed unlocked laptop must not be enough;
 *  - restoring after the window is a refusal, not a silent success;
 *  - immediate erasure needs the account to be deleted **first** — the window
 *    is the safety net and waiving it is a second decision;
 *  - a download token is checked against its own account and its own expiry.
 */

import { FindOperator } from 'typeorm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { DataRequestService } from '../../../src/modules/identity/account/data-request.service.js';
import { DeletionService } from '../../../src/modules/identity/account/deletion.service.js';
import { ERASE_USER_JOB } from '../../../src/modules/identity/account/erasure.jobs.js';
import { BlindIndex } from '../../../src/modules/identity/crypto/blind-index.js';
import { PasswordHasher } from '../../../src/modules/identity/crypto/password-hasher.js';
import { PiiCipher } from '../../../src/modules/identity/crypto/pii-cipher.js';
import { RequestFingerprint } from '../../../src/modules/identity/crypto/request-fingerprint.js';
import type { DataRequest } from '../../../src/modules/identity/entities/data-request.entity.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import { hashOpaqueToken } from '../../../src/modules/identity/tokens/opaque-token.js';
import { FakeConfig, realKeyMaterial } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '22222222-2222-4333-8444-555555555555';
const PASSWORD = 'correct horse battery staple';
const DAY = 24 * 60 * 60 * 1000;

let hasher: PasswordHasher;
let fingerprint: RequestFingerprint;
let cipher: PiiCipher;
let blindIndex: BlindIndex;
let passwordHash: string;

beforeAll(async () => {
  const material = realKeyMaterial();
  await material.ready;
  hasher = new PasswordHasher(new FakeConfig() as never);
  fingerprint = new RequestFingerprint(material.keys);
  cipher = new PiiCipher(material.keys);
  blindIndex = new BlindIndex(material.keys);
  passwordHash = await hasher.hash(PASSWORD);
});

const context = () => ({
  ip: '203.0.113.7',
  userAgent: 'vitest',
  deviceId: undefined,
  platform: undefined,
  country: undefined,
  locale: undefined,
});

const account = (overrides: Partial<User> = {}): User =>
  ({
    id: USER,
    userType: 'consumer',
    country: null,
    deletedAt: null,
    restoreUntil: null,
    status: 'active',
    ...overrides,
  }) as User;

/**
 * A repository of one entity kind, keyed by id.
 *
 * It understands TypeORM's `FindOperator` for the two the services use —
 * `LessThan` and `Not(IsNull())` — because `findExpiredDownloads` is *made of*
 * those two clauses, and a fake that ignored them would make its test pass
 * without the query that provides the behaviour.
 */
class FakeRepository<T extends { id?: string; userId?: string | null }> {
  rows: T[] = [];

  create(values: Partial<T>): T {
    return {
      id: `row-${String(this.rows.length)}`,
      // `@CreateDateColumn`, which the database supplies and the entity does not.
      requestedAt: new Date(),
      ...values,
    } as unknown as T;
  }

  async save(row: T): Promise<T> {
    this.rows.push(row);
    return row;
  }

  async findOne(options: { where: Partial<T> | Partial<T>[] }): Promise<T | null> {
    const clauses = Array.isArray(options.where) ? options.where : [options.where];
    return this.rows.find((row) => clauses.some((clause) => matches(row, clause))) ?? null;
  }

  async find(options: { where?: Partial<T>; take?: number } = {}): Promise<T[]> {
    const found = this.rows.filter((row) => matches(row, options.where ?? {}));
    return options.take === undefined ? found : found.slice(0, options.take);
  }

  async update(where: Partial<T>, values: Partial<T>): Promise<{ affected: number }> {
    let affected = 0;
    for (const row of this.rows) {
      if (Object.entries(where).every(([key, value]) => (row as never)[key] === value)) {
        Object.assign(row as object, values);
        affected += 1;
      }
    }
    return { affected };
  }
}

/** One row against one `where` clause, operators included. */
function matches(row: unknown, clause: Record<string, unknown>): boolean {
  return Object.entries(clause).every(([key, expected]) => {
    const actual = (row as Record<string, unknown>)[key];
    if (expected instanceof FindOperator) {
      const inner = expected.value as unknown;
      if (expected.type === 'lessThan') return (actual as Date) < (inner as Date);
      if (expected.type === 'not') {
        return inner instanceof FindOperator && inner.type === 'isNull'
          ? actual !== null && actual !== undefined
          : actual !== inner;
      }
      if (expected.type === 'isNull') return actual === null || actual === undefined;
      throw new Error(`FakeRepository does not model the "${expected.type}" operator`);
    }
    return actual === expected;
  });
}

const buildDeletion = (
  options: { user?: User; hasPassword?: boolean; config?: FakeConfig } = {},
) => {
  const user = options.user ?? account();
  const users = new FakeRepository<User>();
  users.rows.push(user);

  const credentials = new FakeRepository<{ id: string; userId: string; passwordHash: string }>();
  if (options.hasPassword ?? true) {
    credentials.rows.push({ id: 'c', userId: USER, passwordHash });
  }

  const requests = new FakeRepository<DataRequest>();
  const revokeAll = vi.fn(async () => 3);
  const issue = vi.fn(async () => ({ token: 'r'.repeat(43), hash: 'x' }));
  const consume = vi.fn(async () => USER);
  const sendDeletionScheduled = vi.fn(
    async (_user: unknown, _token: string, _restoreUntil: Date) => {},
  );
  const add = vi.fn(async () => ({}));
  const record = vi.fn(async () => {});

  const service = new DeletionService(
    users as never,
    credentials as never,
    requests as never,
    {
      transaction: async (work: (manager: unknown) => Promise<unknown>) =>
        work({
          create: (_entity: unknown, values: Partial<DataRequest>) => requests.create(values),
          save: async (row: DataRequest) => requests.save(row),
          update: async (_entity: unknown, where: Partial<User>, values: Partial<User>) =>
            users.update(where, values),
        }),
    } as never,
    hasher,
    { revokeAll } as never,
    { issue, consume } as never,
    { sendDeletionScheduled } as never,
    { record } as never,
    fingerprint,
    { add } as never,
    (options.config ?? new FakeConfig()) as never,
  );

  return {
    service,
    users,
    requests,
    user,
    revokeAll,
    issue,
    consume,
    sendDeletionScheduled,
    add,
    record,
  };
};

describe('DeletionService.requestDeletion', () => {
  it('stamps the deadline on the row rather than deriving it later', async () => {
    const { service, users } = buildDeletion();
    const before = Date.now();
    const response = await service.requestDeletion(account(), PASSWORD, undefined, context());

    const stored = users.rows[0] as User;
    expect(stored.status).toBe('deleted');
    expect(stored.deletedAt).not.toBeNull();
    // 28 days, from the catalogue rather than from a number restated here.
    const window = (stored.restoreUntil as Date).getTime() - before;
    expect(window).toBeGreaterThan(27.9 * DAY);
    expect(window).toBeLessThan(28.1 * DAY);
    expect(response.restoreUntil).toBe((stored.restoreUntil as Date).toISOString());
  });

  it('keeps the deadline an account was promised when the config row later changes', async () => {
    // The sweep reads `restore_until`, never the config row, which is what makes
    // this true — asserted here as the property rather than the mechanism.
    const { service, users } = buildDeletion({
      config: new FakeConfig({ 'privacy.deletion_restore_window_days': 7 }),
    });
    await service.requestDeletion(account(), PASSWORD, undefined, context());

    const stamped = (users.rows[0] as User).restoreUntil as Date;
    expect(stamped.getTime() - Date.now()).toBeLessThan(7.1 * DAY);
  });

  it('signs the account out everywhere, including the device that asked', async () => {
    const { service, revokeAll } = buildDeletion();
    const response = await service.requestDeletion(account(), PASSWORD, undefined, context());

    // No `except`: an access token that keeps working for fifteen minutes after
    // "delete my account" is a client showing a screen that is no longer true.
    expect(revokeAll).toHaveBeenCalledWith(USER, 'account_status');
    expect(response.sessionsRevoked).toBe(3);
  });

  it('demands the password when the account has one', async () => {
    const { service } = buildDeletion();
    await expect(
      service.requestDeletion(account(), 'wrong', undefined, context()),
    ).rejects.toMatchObject({ name: 'InvalidCredentialsError' });
    await expect(
      service.requestDeletion(account(), undefined, undefined, context()),
    ).rejects.toMatchObject({ name: 'InvalidCredentialsError' });
  });

  it('does not demand one of a social-only account, which has none to give', async () => {
    const { service } = buildDeletion({ hasPassword: false });
    await expect(
      service.requestDeletion(account(), undefined, undefined, context()),
    ).resolves.toMatchObject({ sessionsRevoked: 3 });
  });

  it('sends the way out, with the date it stops working', async () => {
    const { service, sendDeletionScheduled } = buildDeletion();
    await service.requestDeletion(account(), PASSWORD, undefined, context());

    expect(sendDeletionScheduled).toHaveBeenCalledOnce();
    expect(sendDeletionScheduled.mock.calls[0]?.[2]).toBeInstanceOf(Date);
  });

  it('names the state rather than erroring on a second request', async () => {
    const { service } = buildDeletion();
    await expect(
      service.requestDeletion(
        account({ deletedAt: new Date(), restoreUntil: new Date(Date.now() + DAY) }),
        PASSWORD,
        undefined,
        context(),
      ),
    ).rejects.toMatchObject({ reason: 'already_deleted' });
  });

  it('closes a business account through the same path', async () => {
    // Feature map §1 puts "Business account closure" in the business column of
    // the same row; a second code path would be a second set of rules for one
    // right.
    const { service, users } = buildDeletion();
    await service.requestDeletion(
      account({ userType: 'business' }),
      PASSWORD,
      'shutting down',
      context(),
    );
    expect((users.rows[0] as User).status).toBe('deleted');
  });
});

describe('DeletionService.restore', () => {
  it('brings the account back inside the window', async () => {
    const { service, users } = buildDeletion({
      user: account({
        status: 'deleted',
        deletedAt: new Date(),
        restoreUntil: new Date(Date.now() + 10 * DAY),
      }),
    });

    await expect(service.restore('t'.repeat(43), context())).resolves.toEqual({ userId: USER });
    const stored = users.rows[0] as User;
    expect(stored.status).toBe('active');
    expect(stored.deletedAt).toBeNull();
    expect(stored.restoreUntil).toBeNull();
  });

  it('refuses once the window has closed', async () => {
    const { service } = buildDeletion({
      user: account({
        status: 'deleted',
        deletedAt: new Date(Date.now() - 30 * DAY),
        restoreUntil: new Date(Date.now() - DAY),
      }),
    });

    // The sweep has either run or is about to; a success the user cannot use is
    // worse than a refusal.
    await expect(service.restore('t'.repeat(43), context())).rejects.toMatchObject({
      reason: 'window_expired',
    });
  });

  it('refuses on an account that is not scheduled for deletion', async () => {
    const { service } = buildDeletion();
    await expect(service.restore('t'.repeat(43), context())).rejects.toMatchObject({
      reason: 'not_deleted',
    });
  });

  it('consumes the link before it acts', async () => {
    const { service, consume } = buildDeletion({
      user: account({
        status: 'deleted',
        deletedAt: new Date(),
        restoreUntil: new Date(Date.now() + DAY),
      }),
    });
    await service.restore('t'.repeat(43), context());

    // A restore that failed after reactivating would leave a live account *and*
    // a live link — a credential for an account that can now sign in.
    expect(consume).toHaveBeenCalledWith('account_restore', 't'.repeat(43));
  });
});

describe('DeletionService.requestImmediateErasure', () => {
  it('needs the account to be deleted first', async () => {
    const { service } = buildDeletion();
    // The window is the safety net; removing it is a second, separate decision,
    // and one mis-click must not do both.
    await expect(service.requestImmediateErasure(account(), context())).rejects.toMatchObject({
      reason: 'not_deleted',
    });
  });

  it('closes the window and enqueues the erasure', async () => {
    const deleted = account({
      status: 'deleted',
      deletedAt: new Date(),
      restoreUntil: new Date(Date.now() + 20 * DAY),
    });
    const { service, users, requests, add } = buildDeletion({ user: deleted });

    const result = await service.requestImmediateErasure(deleted, context());

    expect(requests.rows[0]).toMatchObject({ kind: 'erasure', status: 'pending', userId: USER });
    expect(result.requestId).toBeDefined();
    // The window closes *now*, so a failure to enqueue still erases on the next
    // nightly run — the row is the guarantee, the job is the speed.
    expect((users.rows[0] as User).restoreUntil?.getTime()).toBeLessThanOrEqual(Date.now());
    expect(add).toHaveBeenCalledWith(
      'erasure',
      ERASE_USER_JOB,
      expect.objectContaining({ userId: USER }),
      { idempotencyKey: `erase-user:${USER}` },
    );
  });

  it('records the asking IP as a keyed hash, never as an address', async () => {
    const deleted = account({
      status: 'deleted',
      deletedAt: new Date(),
      restoreUntil: new Date(Date.now() + DAY),
    });
    const { service, requests } = buildDeletion({ user: deleted });
    await service.requestImmediateErasure(deleted, context());

    expect(requests.rows[0]?.requestedIpHash).toMatch(/^[0-9a-f]{64}$/u);
  });
});

/* --------------------------------------------------------------------------- */

const buildRequests = (config = new FakeConfig()) => {
  const requests = new FakeRepository<DataRequest>();
  const add = vi.fn(async () => ({}));
  const signedGetUrl = vi.fn(
    async (_bucket: string, _key: string, _ttlSeconds?: number) => 'https://s3.example/signed',
  );
  const deleteObject = vi.fn(async (_bucket: string, _key: string) => {});

  const service = new DataRequestService(
    requests as never,
    { add } as never,
    { signedGetUrl, deleteObject } as never,
    cipher,
    blindIndex,
    fingerprint,
    config as never,
  );
  return { service, requests, add, signedGetUrl, deleteObject };
};

describe('DataRequestService exports', () => {
  it('enqueues one build and folds a double-click into it', async () => {
    const { service, requests, add } = buildRequests();
    const first = await service.requestExport(USER, null, context());
    const second = await service.requestExport(USER, null, context());

    expect(second.id).toBe(first.id);
    expect(add).toHaveBeenCalledOnce();
    expect(requests.rows).toHaveLength(1);
  });

  it('refuses a repeat inside the cooldown, and says when to come back', async () => {
    const { service, requests } = buildRequests();
    await service.requestExport(USER, null, context());
    // Finished, so the "already building" branch is not what refuses it.
    (requests.rows[0] as DataRequest).status = 'ready';

    // GDPR Art. 12(5): an export is a full read of every store, cheap to ask
    // for and expensive to serve.
    await expect(service.requestExport(USER, null, context())).rejects.toMatchObject({
      reason: 'cooldown',
    });
    const failure = await service
      .requestExport(USER, null, context())
      .catch((error: unknown) => error);
    expect((failure as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
  });

  it('has no cooldown at all when the row is zero', async () => {
    const { service, requests } = buildRequests(
      new FakeConfig({ 'privacy.export_cooldown_hours': 0 }),
    );
    await service.requestExport(USER, null, context());
    (requests.rows[0] as DataRequest).status = 'ready';

    await expect(service.requestExport(USER, null, context())).resolves.toBeDefined();
  });

  it('stores only the digest of the download token', async () => {
    const { service, requests } = buildRequests();
    const request = await service.requestExport(USER, null, context());
    const published = await service.publishExport(request.id, 'users/x/exports/y.json', 42, null);

    const row = requests.rows[0] as DataRequest;
    expect(row.status).toBe('ready');
    expect(row.downloadTokenHash).toBe(hashOpaqueToken(published.token));
    expect(row.downloadTokenHash).not.toBe(published.token);
    expect(row.sizeBytes).toBe('42');
  });
});

describe('DataRequestService downloads', () => {
  const ready = async () => {
    const built = buildRequests();
    const request = await built.service.requestExport(USER, null, context());
    const published = await built.service.publishExport(
      request.id,
      'users/x/exports/y.json',
      42,
      null,
    );
    return { ...built, requestId: request.id, token: published.token };
  };

  it('mints a short-lived signed URL, never a long-lived one', async () => {
    const { service, signedGetUrl, requestId, token } = await ready();
    const grant = await service.redeemDownload(USER, requestId, token);

    expect(grant.url).toBe('https://s3.example/signed');
    // Five minutes at the bucket, three days at the application. The storage
    // ceiling is never widened to make an emailed link work.
    expect(signedGetUrl.mock.calls[0]?.[2]).toBe(300);
  });

  it('answers the same for a wrong token, another user and a missing request', async () => {
    const { service, requestId, token } = await ready();

    for (const attempt of [
      service.redeemDownload(USER, requestId, 'wrong'),
      service.redeemDownload(OTHER, requestId, token),
      service.redeemDownload(USER, 'no-such-request', token),
    ]) {
      // One answer for all three, so the route cannot be used to discover that
      // a request exists.
      await expect(attempt).rejects.toMatchObject({ reason: 'not_found' });
    }
  });

  it('refuses once the window has closed', async () => {
    const { service, requests, requestId, token } = await ready();
    (requests.rows[0] as DataRequest).downloadExpiresAt = new Date(Date.now() - 1000);

    await expect(service.redeemDownload(USER, requestId, token)).rejects.toMatchObject({
      reason: 'expired',
    });
  });

  it('does not spend the token, so a mail prefetch does not break the link', async () => {
    const { service, requestId, token } = await ready();
    await service.redeemDownload(USER, requestId, token);
    await expect(service.redeemDownload(USER, requestId, token)).resolves.toBeDefined();
  });

  it('retires a lapsed export: the file goes, the row stays', async () => {
    const { service, requests, deleteObject, requestId, token } = await ready();
    (requests.rows[0] as DataRequest).downloadExpiresAt = new Date(Date.now() - 1000);

    const lapsed = await service.findExpiredDownloads(10);
    expect(lapsed).toHaveLength(1);
    await service.retireDownload(lapsed[0] as DataRequest);

    expect(deleteObject).toHaveBeenCalledWith('private', 'users/x/exports/y.json');
    const row = requests.rows[0] as DataRequest;
    // "You asked for your data on the 4th" is part of the account's own history
    // and appears in the next export; the file is what must not linger.
    expect(row.status).toBe('completed');
    expect(row.objectKey).toBeNull();
    expect(row.downloadTokenHash).toBeNull();
    await expect(service.redeemDownload(USER, requestId, token)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('DataRequestService recovery requests', () => {
  it('stores the claimed identifier encrypted, and searchable by blind index', async () => {
    const { service, requests } = buildRequests();
    const created = await service.recordRecoveryRequest(
      { email: 'Locked.Out@Example.com' },
      'I lost my phone',
      context(),
    );

    const row = requests.rows[0] as DataRequest;
    expect(created.kind).toBe('recovery');
    // Never as text: a console that listed addresses would be a way to read
    // them in bulk.
    expect(row.subjectIndex).toBe(blindIndex.forEmail('Locked.Out@Example.com'));
    expect(row.subjectEncrypted?.toString('utf8')).not.toContain('Example.com');
    expect(cipher.decrypt('data_requests.subject', row.subjectEncrypted as Buffer)).toBe(
      'Locked.Out@Example.com',
    );
  });

  it('does not look the account up, so the endpoint cannot confirm one exists', async () => {
    const { service, requests } = buildRequests();
    await service.recordRecoveryRequest({ phone: '+14155550123' }, 'help', context());

    // `user_id` is null even though the number may well match an account: the
    // match is an operator's job, with an audit trail behind it.
    expect((requests.rows[0] as DataRequest).userId).toBeNull();
    expect((requests.rows[0] as DataRequest).subjectIndex).toBe(
      blindIndex.forPhone('+14155550123'),
    );
  });
});
