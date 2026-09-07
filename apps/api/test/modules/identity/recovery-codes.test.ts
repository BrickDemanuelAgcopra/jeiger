/**
 * Recovery codes: the way back in when the second factor is gone (`AUTH-4`).
 *
 * Four properties, and every one of them is a way somebody gets locked out — or
 * does not get locked out when they should be:
 *
 *  - a code works **once**;
 *  - regenerating **replaces the whole set**, so an old printed sheet dies;
 *  - a code is scoped to **its own account**;
 *  - transcription is forgiven the way Crockford base32 forgives it, because
 *    these are read off paper by somebody who has just lost their phone.
 */

import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { UserRecoveryCode } from '../../../src/modules/identity/entities/user-recovery-code.entity.js';
import {
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_GROUPS,
  RECOVERY_CODE_GROUP_LENGTH,
} from '../../../src/modules/identity/identity.constants.js';
import {
  RecoveryCodesService,
  normaliseRecoveryCode,
} from '../../../src/modules/identity/mfa/recovery-codes.service.js';

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '22222222-2222-4333-8444-555555555555';

/**
 * The rows, plus the conditional `UPDATE … WHERE used_at IS NULL` that makes
 * "one code, one use" true.
 *
 * Modelled honestly for the same reason `totp.test.ts` models its own: a fake
 * that always updated would make the single-use test pass without the clause
 * that provides it.
 */
class FakeRecoveryRepository {
  rows: UserRecoveryCode[] = [];

  async count(options: { where: { userId: string; usedAt?: unknown } }): Promise<number> {
    const unusedOnly = 'usedAt' in options.where;
    return this.rows.filter(
      (row) => row.userId === options.where.userId && (!unusedOnly || row.usedAt === null),
    ).length;
  }

  async delete(where: { userId: string }): Promise<{ affected: number }> {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => row.userId !== where.userId);
    return { affected: before - this.rows.length };
  }

  createQueryBuilder() {
    let userId = '';
    let hash = '';
    let values: Partial<UserRecoveryCode> = {};
    const builder = {
      update: () => builder,
      set: (next: Partial<UserRecoveryCode>) => {
        values = next;
        return builder;
      },
      where: (_clause: string, parameters: { userId: string; hash: string }) => {
        userId = parameters.userId;
        hash = parameters.hash;
        return builder;
      },
      execute: async (): Promise<{ affected: number }> => {
        const row = this.rows.find(
          (candidate) =>
            candidate.userId === userId &&
            candidate.codeHash === hash &&
            candidate.usedAt === null,
        );
        if (row === undefined) return { affected: 0 };
        Object.assign(row, values);
        return { affected: 1 };
      },
    };
    return builder;
  }
}

/** The one-transaction slice of `DataSource` that `regenerate` uses. */
class FakeDataSource {
  constructor(private readonly repository: FakeRecoveryRepository) {}

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({
      delete: async (_entity: unknown, where: { userId: string }) =>
        this.repository.delete(where),
      insert: async (_entity: unknown, rows: { userId: string; codeHash: string }[]) => {
        for (const row of rows) {
          this.repository.rows.push(
            Object.assign(new UserRecoveryCode(), {
              id: `${row.userId}:${String(this.repository.rows.length)}`,
              userId: row.userId,
              codeHash: row.codeHash,
              usedAt: null,
              createdAt: new Date(),
            }),
          );
        }
      },
    });
  }
}

const build = (): { service: RecoveryCodesService; repository: FakeRecoveryRepository } => {
  const repository = new FakeRecoveryRepository();
  return {
    service: new RecoveryCodesService(repository as never, new FakeDataSource(repository) as never),
    repository,
  };
};

describe('normaliseRecoveryCode', () => {
  it('forgives the transcription errors a person actually makes', () => {
    // Crockford's substitutions: the reader cannot tell O from 0, or I and L
    // from 1, off a printed sheet — so the decoder is told about it rather than
    // the person being told they typed it wrong.
    expect(normaliseRecoveryCode('o1ilo-ABCDE-abcde-12345-ZZZZZ')).toBe(
      normaliseRecoveryCode('01110ABCDEABCDE12345ZZZZZ'),
    );
    // Dashes and spacing are display only.
    expect(normaliseRecoveryCode(' abcde-fghjk ')).toBe('ABCDEFGHJK');
  });
});

describe('RecoveryCodesService', () => {
  it('mints a readable, high-entropy set and stores only digests', async () => {
    const { service, repository } = build();
    const codes = await service.regenerate(USER);

    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) {
      expect(code.split('-')).toHaveLength(RECOVERY_CODE_GROUPS);
      expect(code.replaceAll('-', '')).toHaveLength(
        RECOVERY_CODE_GROUPS * RECOVERY_CODE_GROUP_LENGTH,
      );
    }

    // Nothing recoverable is stored: the row holds `sha256(normalised)`, which
    // is safe unkeyed only because the code carries 125 bits.
    const first = codes[0] as string;
    const expected = createHash('sha256').update(normaliseRecoveryCode(first)).digest('hex');
    expect(repository.rows.map((row) => row.codeHash)).toContain(expected);
    for (const row of repository.rows) expect(row.codeHash).not.toContain(first);
  });

  it('spends a code exactly once', async () => {
    const { service } = build();
    const [code] = await service.regenerate(USER);

    expect(await service.remaining(USER)).toBe(RECOVERY_CODE_COUNT);
    expect(await service.consume(USER, code as string)).toBe(true);
    expect(await service.remaining(USER)).toBe(RECOVERY_CODE_COUNT - 1);
    // The second submission is the replay this table's conditional UPDATE exists
    // to refuse.
    expect(await service.consume(USER, code as string)).toBe(false);
  });

  it('accepts a code however the reader typed it', async () => {
    const { service } = build();
    const [code] = await service.regenerate(USER);
    const typed = (code as string).replaceAll('-', ' ').toLowerCase();

    expect(await service.consume(USER, typed)).toBe(true);
  });

  it('keeps the used row, because support has to be able to see it', async () => {
    const { service, repository } = build();
    const [code] = await service.regenerate(USER);
    await service.consume(USER, code as string);

    const used = repository.rows.filter((row) => row.usedAt !== null);
    expect(used).toHaveLength(1);
    // "This code was used at 03:14" is what answers an account-takeover report;
    // a row that vanished on use could not.
    expect(await service.summaryFor(USER)).toEqual({
      total: RECOVERY_CODE_COUNT,
      remaining: RECOVERY_CODE_COUNT - 1,
    });
  });

  it('replaces the whole set, so an old printed sheet stops working', async () => {
    const { service } = build();
    const first = await service.regenerate(USER);
    const second = await service.regenerate(USER);

    expect(await service.remaining(USER)).toBe(RECOVERY_CODE_COUNT);
    expect(await service.consume(USER, first[0] as string)).toBe(false);
    expect(await service.consume(USER, second[0] as string)).toBe(true);
  });

  it('will not let one account’s code satisfy another’s challenge', async () => {
    const { service } = build();
    const [mine] = await service.regenerate(USER);
    await service.regenerate(OTHER);

    // The digest is unique across the table, so the lookup would match without
    // the `user_id` clause — which is exactly why the clause is in the `WHERE`
    // rather than in a follow-up `if`.
    expect(await service.consume(OTHER, mine as string)).toBe(false);
    expect(await service.consume(USER, mine as string)).toBe(true);
  });

  it('clears every code when the last factor goes', async () => {
    const { service } = build();
    await service.regenerate(USER);
    await service.clear(USER);

    // Live codes on an account with no second factor are a second password.
    expect(await service.remaining(USER)).toBe(0);
  });
});
