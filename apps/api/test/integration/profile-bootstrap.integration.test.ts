/**
 * TASK-125 (PRD §12 q678, q684) against PostgreSQL: the row registration now
 * creates, and the backfill for accounts made before it.
 *
 * - `ProfileBootstrapService.createFor` writes the registered name and
 *   `NEW_ACCOUNT_PROFILE_PRIVACY`, and leaves an existing row exactly as it is.
 * - `BackfillProfileRows` gives every account with no row one, skips a
 *   `deleted` account and an account that already has a row, and its `down`
 *   removes only the rows it created that nobody has touched since.
 * - `PROFILE_NAMES` then names the person: the read q678 is about.
 */

import { randomBytes } from 'node:crypto';

import { NEW_ACCOUNT_PROFILE_PRIVACY } from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { BackfillProfileRows1789012100000 } from '../../src/migrations/1789012100000-BackfillProfileRows.js';
import { ProfileBootstrapService } from '../../src/modules/profile/directory/profile-bootstrap.service.js';
import { ProfileNamesService } from '../../src/modules/profile/directory/profile-names.service.js';
import { applyFullSchema } from './support/full-schema.js';

describe('profile rows for new and existing accounts (TASK-125)', () => {
  let dataSource: DataSource;
  const migration = new BackfillProfileRows1789012100000();

  async function run(direction: 'up' | 'down'): Promise<void> {
    const runner = dataSource.createQueryRunner();
    try {
      await migration[direction](runner);
    } finally {
      await runner.release();
    }
  }

  async function account(displayName: string | null, status = 'active'): Promise<string> {
    const deleted = status === 'deleted';
    const rows = (await dataSource.query(
      `INSERT INTO users (email_encrypted, email_index, display_name, status, deleted_at, restore_until)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        randomBytes(32),
        randomBytes(32).toString('hex'),
        displayName,
        status,
        deleted ? new Date() : null,
        deleted ? new Date(Date.now() + 86_400_000) : null,
      ],
    )) as { id: string }[];
    return rows[0]?.id ?? '';
  }

  async function profile(userId: string) {
    const rows = (await dataSource.query(
      `SELECT display_name, privacy_json, created_at = updated_at AS untouched FROM profiles WHERE user_id = $1`,
      [userId],
    )) as { display_name: string | null; privacy_json: unknown; untouched: boolean }[];
    return rows[0];
  }

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
        DATABASE_POOL_MAX: 2,
        OTEL_SERVICE_NAME: 'jeiger-api-integration',
      }),
    );
    await dataSource.initialize();
  }, 240_000);

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    // The full schema ran the backfill once already; each case starts from no
    // ledger, whatever the case before it left.
    const [ledger] = (await dataSource.query(
      `SELECT to_regclass('profile_backfill_q678') IS NOT NULL AS present`,
    )) as { present: boolean }[];
    if (ledger?.present === true) await run('down');
  });

  it('registration: the row carries the registered name and the new-account privacy', async () => {
    const id = await account('Ava Reyes');
    await new ProfileBootstrapService(dataSource).createFor(id, 'Ava Reyes');

    expect(await profile(id)).toMatchObject({
      display_name: 'Ava Reyes',
      privacy_json: NEW_ACCOUNT_PROFILE_PRIVACY,
    });
    const names = await new ProfileNamesService(dataSource).displayNamesOf([id]);
    expect(names.get(id)).toBe('Ava Reyes');
    await run('up');
  });

  it('registration: an existing row is left exactly as it is', async () => {
    const id = await account('Ben Okafor');
    await dataSource.query(
      `INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Ben (edited)')`,
      [id],
    );
    await new ProfileBootstrapService(dataSource).createFor(id, 'Ben Okafor');

    const row = await profile(id);
    expect(row?.display_name).toBe('Ben (edited)');
    expect(row?.privacy_json).not.toEqual(NEW_ACCOUNT_PROFILE_PRIVACY);
    await run('up');
  });

  it('backfill: every account without a row gets one, deleted accounts and existing rows excepted', async () => {
    const plain = await account('Cleo Park');
    const blank = await account('   ');
    const deleted = await account('Dana Gone', 'deleted');
    const edited = await account('Eli Moss');
    await dataSource.query(
      `INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Eli (edited)')`,
      [edited],
    );

    await run('up');

    expect(await profile(plain)).toMatchObject({
      display_name: 'Cleo Park',
      privacy_json: NEW_ACCOUNT_PROFILE_PRIVACY,
    });
    expect((await profile(blank))?.display_name).toBeNull();
    expect(await profile(deleted)).toBeUndefined();
    expect((await profile(edited))?.display_name).toBe('Eli (edited)');
    // The one read q678 is about.
    const names = await new ProfileNamesService(dataSource).displayNamesOf([plain]);
    expect(names.get(plain)).toBe('Cleo Park');
  });

  it('backfill down: removes only the untouched rows it created', async () => {
    const untouched = await account('Fay Lund');
    const touched = await account('Gus Ortiz');
    const preexisting = await account('Hal Ng');
    await dataSource.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Hal')`, [
      preexisting,
    ]);

    await run('up');
    await dataSource.query(
      `UPDATE profiles SET bio = 'mine now', updated_at = now() + interval '1 second' WHERE user_id = $1`,
      [touched],
    );
    await run('down');

    expect(await profile(untouched)).toBeUndefined();
    expect((await profile(touched))?.display_name).toBe('Gus Ortiz');
    expect((await profile(preexisting))?.display_name).toBe('Hal');
    await run('up');
  });
});
