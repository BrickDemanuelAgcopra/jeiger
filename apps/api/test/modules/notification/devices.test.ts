/**
 * `device_tokens` — the store, the directory and `/me/devices` (`NOT-1`, P34).
 *
 * The three assertions that matter most are the ones whose failure is silent:
 *
 * 1. **A registration re-points an existing row rather than inserting.**
 *    `token_hash` is unique across the table, so getting this wrong is either a
 *    constraint violation on every reinstall or — worse, if it were made
 *    per-user — one person's notifications on another person's lock screen.
 * 2. **No response and no export carries the token.** A field added to
 *    `toRegisteredDevice` by habit would leak a live push token into an archive
 *    users download and forward.
 * 3. **A directory failure resolves to "no devices".** If it threw, one
 *    PostgreSQL blip would dead-letter every push template in the system and
 *    send the email half of each trigger five times.
 */

import { NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import {
  DEVICE_FINGERPRINT_LENGTH,
  RegisteredDeviceSchema,
  type DeviceRegistration,
} from '@jeiger/contracts';

import type { DeviceTokenRow } from '../../../src/modules/notification/devices/device-token.entity.js';
import {
  DeviceTokenService,
  PUSH_FANOUT_LIMIT,
  toRegisteredDevice,
} from '../../../src/modules/notification/devices/device-token.service.js';
import {
  DeviceTokenStore,
  deviceFingerprint,
  deviceTokenHash,
} from '../../../src/modules/notification/devices/device-token.store.js';
import { MeDevicesController } from '../../../src/modules/notification/devices/me-devices.controller.js';

/* -------------------------------------------------------------------------- */
/* A repository fake, in-memory                                               */
/* -------------------------------------------------------------------------- */

interface StoredRow extends Omit<DeviceTokenRow, 'createdAt' | 'lastSeenAt'> {
  createdAt: Date;
  lastSeenAt: Date;
}

/**
 * Enough of `Repository<DeviceTokenRow>` for this store, with the two
 * behaviours the real one has that a plainer fake would not: `upsert` conflicts
 * on `tokenHash` rather than on the primary key, and the query builder's
 * `addSelect('d.token')` is what makes the token visible at all.
 */
class FakeRepository {
  readonly rows: StoredRow[] = [];
  readonly upserts: { values: Record<string, unknown>; options: unknown }[] = [];

  async upsert(values: Record<string, unknown>, options: unknown): Promise<void> {
    this.upserts.push({ values, options });
    const hash = values['tokenHash'] as string;
    const existing = this.rows.find((row) => row.tokenHash === hash);

    if (existing === undefined) {
      this.rows.push({
        id: `id-${String(this.rows.length + 1)}`,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        ...(values as unknown as Omit<StoredRow, 'id' | 'createdAt'>),
      });
      return;
    }
    Object.assign(existing, values);
  }

  async findOne(query: { where: { tokenHash: string } }): Promise<StoredRow | null> {
    // Mirrors `select: false`: the default read has no token.
    const row = this.rows.find((candidate) => candidate.tokenHash === query.where.tokenHash);
    return row === undefined ? null : { ...row, token: '' };
  }

  async find(query: { where: { userId: string } }): Promise<StoredRow[]> {
    return this.rows
      .filter((row) => row.userId === query.where.userId)
      .map((row) => Object.assign(structuredClone(row), { token: '' }));
  }

  async update(
    criteria: Record<string, unknown>,
    changes: Record<string, unknown>,
  ): Promise<{ affected: number }> {
    let affected = 0;
    for (const row of this.rows) {
      if (!this.matches(row, criteria)) continue;
      Object.assign(row, changes);
      affected += 1;
    }
    return { affected };
  }

  async delete(criteria: { userId: string }): Promise<{ affected: number }> {
    const before = this.rows.length;
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      if (this.rows[index]?.userId === criteria.userId) this.rows.splice(index, 1);
    }
    return { affected: before - this.rows.length };
  }

  createQueryBuilder() {
    let userId = '';
    let liveOnly = false;
    const builder = {
      addSelect: () => builder,
      where: (_clause: string, parameters: { userId: string }) => {
        userId = parameters.userId;
        return builder;
      },
      andWhere: (clause: string) => {
        if (clause.includes('disabled_at IS NULL')) liveOnly = true;
        return builder;
      },
      orderBy: () => builder,
      getMany: async (): Promise<StoredRow[]> =>
        this.rows
          .filter((row) => row.userId === userId)
          .filter((row) => !liveOnly || row.disabledAt === null)
          // Newest-seen first, as the real `ORDER BY last_seen_at DESC` is.
          .toSorted((left, right) => right.lastSeenAt.getTime() - left.lastSeenAt.getTime()),
    };
    return builder;
  }

  private matches(row: StoredRow, criteria: Record<string, unknown>): boolean {
    for (const [field, expected] of Object.entries(criteria)) {
      // The store passes `IsNull()` for `disabledAt`; anything that is not a
      // plain value is treated as "is null", which is the only operator used.
      if (typeof expected === 'object' && expected !== null) {
        if (row[field as keyof StoredRow] !== null) return false;
        continue;
      }
      if (row[field as keyof StoredRow] !== expected) return false;
    }
    return true;
  }
}

function store(): { store: DeviceTokenStore; repository: FakeRepository } {
  const repository = new FakeRepository();
  return { store: new DeviceTokenStore(repository as never), repository };
}

const registration = (token: string, overrides: Partial<DeviceRegistration> = {}) =>
  ({ token, platform: 'ios', ...overrides }) as DeviceRegistration;

/* -------------------------------------------------------------------------- */
/* The derivations                                                            */
/* -------------------------------------------------------------------------- */

describe('the token derivations', () => {
  it('hashes with SHA-256, the shape the unique index checks', () => {
    const token = 'f'.repeat(64);
    expect(deviceTokenHash(token)).toBe(createHash('sha256').update(token).digest('hex'));
    expect(deviceTokenHash(token)).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('fingerprints the hash, not the token', () => {
    const hash = deviceTokenHash('abc');
    expect(deviceFingerprint(hash)).toBe(hash.slice(0, DEVICE_FINGERPRINT_LENGTH));
    // Two steps from the credential: even the full fingerprint is a truncated
    // digest rather than a truncated token.
    expect('abc').not.toContain(deviceFingerprint(hash));
  });
});

/* -------------------------------------------------------------------------- */
/* The store                                                                  */
/* -------------------------------------------------------------------------- */

describe('DeviceTokenStore.register', () => {
  it('upserts on the token hash, not the primary key', async () => {
    const { store: devices, repository } = store();
    await devices.register('u1', registration('t1'));

    expect(repository.upserts[0]?.options).toMatchObject({
      conflictPaths: ['tokenHash'],
      skipUpdateIfNoValuesChanged: true,
    });
  });

  it('is idempotent: a repeat refreshes the row instead of adding one', async () => {
    const { store: devices, repository } = store();
    await devices.register('u1', registration('t1'));
    await devices.register('u1', registration('t1'));

    expect(repository.rows).toHaveLength(1);
  });

  it('moves a token to the account that just authenticated with it', async () => {
    // A wiped handset keeps its FCM token. Two owners holding one token means
    // one person's notifications on another person's lock screen.
    const { store: devices, repository } = store();
    await devices.register('first-owner', registration('t1'));
    await devices.register('second-owner', registration('t1'));

    expect(repository.rows).toHaveLength(1);
    expect(repository.rows[0]?.userId).toBe('second-owner');
  });

  it('re-activates a row a provider had marked unregistered', async () => {
    const { store: devices, repository } = store();
    await devices.register('u1', registration('t1'));
    await devices.disable(deviceTokenHash('t1'), 'unregistered');
    expect(repository.rows[0]?.disabledAt).not.toBeNull();

    // A token presented again is proof that it works.
    await devices.register('u1', registration('t1'));
    expect(repository.rows[0]?.disabledAt).toBeNull();
    expect(repository.rows[0]?.disabledReason).toBeNull();
  });

  it('records the descriptive fields as null when the phone sent none', async () => {
    const { store: devices, repository } = store();
    await devices.register('u1', registration('t1'));

    expect(repository.rows[0]).toMatchObject({
      deviceName: null,
      appVersion: null,
      locale: null,
    });
  });
});

describe('DeviceTokenStore reads and writes', () => {
  it('returns the token only from the dispatcher’s read', async () => {
    const { store: devices } = store();
    await devices.register('u1', registration('t1', { locale: 'en-GB' }));

    const live = await devices.liveTokensFor('u1');
    expect(live).toEqual([{ id: 'id-1', token: 't1', platform: 'ios', locale: 'en-GB' }]);

    // Every other read goes through `select: false`.
    const row = await devices.byHash(deviceTokenHash('t1'));
    expect(row?.token).toBe('');
  });

  it('leaves a disabled device out of the dispatcher’s read and in the list', async () => {
    const { store: devices } = store();
    await devices.register('u1', registration('t1'));
    await devices.register('u1', registration('t2', { platform: 'android' }));
    await devices.disable(deviceTokenHash('t1'), 'unregistered');

    expect((await devices.liveTokensFor('u1')).map((device) => device.token)).toEqual(['t2']);
    // Kept, so a settings screen can say why the phone stopped.
    expect(await devices.listFor('u1')).toHaveLength(2);
  });

  it('keeps the first reason a token was disabled for', async () => {
    const { store: devices, repository } = store();
    await devices.register('u1', registration('t1'));

    expect(await devices.disable(deviceTokenHash('t1'), 'unregistered')).toBe(true);
    expect(await devices.disable(deviceTokenHash('t1'), 'removed_by_user')).toBe(false);
    expect(repository.rows[0]?.disabledReason).toBe('unregistered');
  });

  it('scopes a removal by the owner, so a guessed uuid does nothing', async () => {
    const { store: devices, repository } = store();
    await devices.register('u1', registration('t1'));
    const id = repository.rows[0]?.id ?? '';

    expect(await devices.removeForUser('someone-else', id)).toBe(false);
    expect(repository.rows[0]?.disabledAt).toBeNull();

    expect(await devices.removeForUser('u1', id)).toBe(true);
    expect(repository.rows[0]?.disabledReason).toBe('removed_by_user');
  });

  it('erases every row for an account and reports the count', async () => {
    const { store: devices } = store();
    await devices.register('u1', registration('t1'));
    await devices.register('u1', registration('t2'));
    await devices.register('u2', registration('t3'));

    expect(await devices.eraseFor('u1')).toBe(2);
    expect(await devices.eraseFor('u1')).toBe(0);
    expect(await devices.listFor('u2')).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* The directory                                                              */
/* -------------------------------------------------------------------------- */

describe('DeviceTokenService as the push directory', () => {
  it('answers with the platform beside each token', async () => {
    const { store: devices } = store();
    const service = new DeviceTokenService(devices);
    await devices.register('u1', registration('t1', { platform: 'android' }));

    expect(await service.targetsFor('u1')).toEqual([{ token: 't1', platform: 'android' }]);
  });

  it('caps the fan-out, dropping the stalest devices', async () => {
    const { store: devices, repository } = store();
    const service = new DeviceTokenService(devices);

    for (let index = 0; index < PUSH_FANOUT_LIMIT + 3; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- ordering is the point.
      await devices.register('u1', registration(`t${String(index)}`));
      const row = repository.rows.at(-1);
      if (row !== undefined) row.lastSeenAt = new Date(2026, 0, index + 1);
    }

    const targets = await service.targetsFor('u1');
    expect(targets).toHaveLength(PUSH_FANOUT_LIMIT);
    // Newest-seen first, so the three that fell off are the stalest.
    expect(targets[0]?.token).toBe(`t${String(PUSH_FANOUT_LIMIT + 2)}`);
  });

  it('resolves to no devices when the database is unreachable', async () => {
    const broken = {
      liveTokensFor: vi.fn(async () => {
        throw new Error('connection terminated');
      }),
    };
    const service = new DeviceTokenService(broken as never);

    // A throw here would dead-letter every push template in the system on one
    // PostgreSQL blip, and send the email half of each trigger five times.
    expect(await service.targetsFor('u1')).toEqual([]);
  });

  it('swallows a failure while pruning, because the send already happened', async () => {
    const broken = {
      disable: vi.fn(async () => {
        throw new Error('connection terminated');
      }),
    };
    const service = new DeviceTokenService(broken as never);

    await expect(service.disable('t1', 'unregistered')).resolves.toBeUndefined();
  });

  it('does not swallow a registration failure, which somebody is waiting on', async () => {
    const broken = {
      register: vi.fn(async () => {
        throw new Error('connection terminated');
      }),
    };
    const service = new DeviceTokenService(broken as never);

    // A phone told "registered" when nothing was written would silently never
    // receive anything.
    await expect(service.register('u1', registration('t1'))).rejects.toThrow(
      'connection terminated',
    );
  });
});

describe('toRegisteredDevice', () => {
  const row = {
    id: '3f25a1c0-0000-4000-8000-000000000001',
    userId: 'u1',
    token: 'the-live-token',
    tokenHash: deviceTokenHash('the-live-token'),
    platform: 'ios',
    deviceName: 'iPhone',
    appVersion: '1.0.0',
    locale: 'en',
    createdAt: new Date('2026-09-12T10:00:00.000Z'),
    lastSeenAt: new Date('2026-09-12T11:00:00.000Z'),
    disabledAt: null,
    disabledReason: null,
  } as unknown as DeviceTokenRow;

  it('produces exactly the contract shape', () => {
    expect(RegisteredDeviceSchema.safeParse(toRegisteredDevice(row)).success).toBe(true);
  });

  it('never carries the token, even when the row was read with it', () => {
    const projected = toRegisteredDevice(row) as Record<string, unknown>;
    expect(Object.keys(projected)).not.toContain('token');
    expect(JSON.stringify(projected)).not.toContain('the-live-token');
    expect(projected['tokenFingerprint']).toBe(row.tokenHash.slice(0, DEVICE_FINGERPRINT_LENGTH));
  });
});

/* -------------------------------------------------------------------------- */
/* /me/devices                                                                */
/* -------------------------------------------------------------------------- */

describe('MeDevicesController', () => {
  function controller() {
    const { store: devices } = store();
    return { controller: new MeDevicesController(new DeviceTokenService(devices)), devices };
  }

  const request = { user: { id: 'u1' } };

  it('registers the calling device and answers without the token', async () => {
    const { controller: routes } = controller();

    const device = await routes.register(request, {
      token: 'f'.repeat(64),
      platform: 'ios',
      deviceName: 'iPhone',
    });

    expect(device.platform).toBe('ios');
    expect(device.tokenFingerprint).toHaveLength(DEVICE_FINGERPRINT_LENGTH);
    expect(Object.keys(device)).not.toContain('token');
  });

  it('omits the optional fields rather than sending undefined through', async () => {
    const { controller: routes } = controller();
    const device = await routes.register(request, { token: 't1', platform: 'android' });

    expect(device.deviceName).toBeNull();
    expect(device.appVersion).toBeNull();
  });

  it('lists this account’s devices, disabled ones included', async () => {
    const { controller: routes, devices } = controller();
    await routes.register(request, { token: 't1', platform: 'ios' });
    await routes.register(request, { token: 't2', platform: 'android' });
    await devices.disable(deviceTokenHash('t1'), 'unregistered');

    const { devices: listed } = await routes.list(request);
    expect(listed).toHaveLength(2);
    expect(listed.filter((device) => device.disabledReason === 'unregistered')).toHaveLength(1);
  });

  it('removes one device and answers 404 for anything that is not the caller’s', async () => {
    const { controller: routes } = controller();
    const registered = await routes.register(request, { token: 't1', platform: 'ios' });

    await expect(routes.remove(request, registered.id)).resolves.toBeUndefined();
    // Identical answer for "not yours" and "does not exist", so the route is
    // not an existence oracle — and for a second tap on Remove.
    await expect(routes.remove(request, registered.id)).rejects.toThrow(NotFoundException);
    await expect(routes.remove({ user: { id: 'someone-else' } }, registered.id)).rejects.toThrow(
      NotFoundException,
    );
  });
});
