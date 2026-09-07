/**
 * Recovery codes — the way back in when the second factor is gone (`AUTH-4`).
 *
 * A second factor whose only failure mode is "buy a new phone and lose the
 * account" is not one anybody should enable, so a set of these is generated
 * with the very first factor rather than being an extra screen somebody skips.
 *
 * **Crockford base32, and its normalisation, are the design.** These are read
 * off a printed sheet by a person who has just lost their phone, so `O` decodes
 * as `0` and `I`/`L` as `1` — the transcription errors people actually make,
 * handled rather than rejected — and the dashes are display only. Twenty-five
 * symbols from a 32-symbol alphabet is exactly 125 bits, which is why the
 * stored digest can be a plain `sha256` (`hashOpaqueToken`) and not the keyed
 * hash a six-digit OTP needs: there is no dictionary to attack.
 *
 * **Consumption is a conditional `UPDATE`.** `SET used_at = now() WHERE
 * code_hash = $1 AND used_at IS NULL`, acting only if it touched a row — so two
 * concurrent submissions of one code produce one success and one refusal. A
 * read followed by a write would let both in, which is the entire property
 * "one code, one use" is supposed to have.
 *
 * **A used row is kept.** "This code was used at 03:14" is what a support agent
 * needs during an account-takeover report, and a row that vanishes on use
 * cannot answer it. Only regeneration removes rows, and it removes all of them
 * — a half-replaced set would leave old codes live, which is precisely what
 * somebody regenerating is trying to stop.
 */

import { randomInt } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository, type EntityManager } from 'typeorm';

import { UserRecoveryCode } from '../entities/user-recovery-code.entity.js';
import {
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_GROUPS,
  RECOVERY_CODE_GROUP_LENGTH,
} from '../identity.constants.js';
import { hashOpaqueToken } from '../tokens/opaque-token.js';

/**
 * Fold a typed code into the canonical form the digest was taken over.
 *
 * Upper-case, dashes and spaces removed, and Crockford's three substitutions.
 * Exported because the *only* way a stored hash and a typed code can agree is
 * for both to have gone through this one function — the same argument
 * `normaliseEmail` makes in `blind-index.ts`.
 */
export function normaliseRecoveryCode(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/[\s-]/gu, '')
    .replaceAll('O', '0')
    .replaceAll('I', '1')
    .replaceAll('L', '1');
}

/** One code, as it is printed: five groups of five. */
function mintRecoveryCode(): string {
  const groups: string[] = [];
  for (let group = 0; group < RECOVERY_CODE_GROUPS; group += 1) {
    let chars = '';
    for (let index = 0; index < RECOVERY_CODE_GROUP_LENGTH; index += 1) {
      // `randomInt`, not `Math.random`: the second is a PRNG whose state is
      // recoverable from a handful of outputs, and predicting a recovery code
      // is a full account takeover.
      // `charAt`, not `[index]`: `noUncheckedIndexedAccess` types the latter as
      // `string | undefined`, and a `?? ''` at a call site that cannot be
      // undefined is a silent way to shorten a code.
      chars += RECOVERY_CODE_ALPHABET.charAt(randomInt(0, RECOVERY_CODE_ALPHABET.length));
    }
    groups.push(chars);
  }
  return groups.join('-');
}

@Injectable()
export class RecoveryCodesService {
  constructor(
    @InjectRepository(UserRecoveryCode) private readonly codes: Repository<UserRecoveryCode>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** How many are left. Zero on an account with 2FA is worth a warning banner. */
  async remaining(userId: string): Promise<number> {
    return this.codes.count({ where: { userId, usedAt: IsNull() } });
  }

  /**
   * Replace the whole set and return the new codes, once.
   *
   * One transaction: an account that had its old codes deleted and its new ones
   * fail to insert would be an account with a second factor and no way past it.
   */
  async regenerate(userId: string): Promise<string[]> {
    const plain = Array.from({ length: RECOVERY_CODE_COUNT }, () => mintRecoveryCode());

    await this.dataSource.transaction(async (manager) => {
      await manager.delete(UserRecoveryCode, { userId });
      await manager.insert(
        UserRecoveryCode,
        plain.map((code) => ({
          userId,
          codeHash: hashOpaqueToken(normaliseRecoveryCode(code)),
        })),
      );
    });

    return plain;
  }

  /**
   * Spend one code for one account.
   *
   * Scoped by `user_id` in the `WHERE` clause rather than checked afterwards:
   * the hash is unique across the table, so a match on hash alone would let a
   * code belonging to somebody else satisfy this account's challenge if the
   * two ever collided. A clause cannot be forgotten the way a follow-up `if`
   * can — the same reasoning `SessionService.revokeOne` gives.
   */
  async consume(userId: string, code: string): Promise<boolean> {
    const result = await this.codes
      .createQueryBuilder()
      .update(UserRecoveryCode)
      .set({ usedAt: new Date() })
      .where('user_id = :userId AND code_hash = :hash AND used_at IS NULL', {
        userId,
        hash: hashOpaqueToken(normaliseRecoveryCode(code)),
      })
      .execute();

    return (result.affected ?? 0) > 0;
  }

  /** Drop every code. Called when the last second factor is removed. */
  async clear(userId: string, manager?: EntityManager): Promise<void> {
    const repository = manager?.getRepository(UserRecoveryCode) ?? this.codes;
    await repository.delete({ userId });
  }

  /** What the export reports: created and used, never the codes themselves. */
  async summaryFor(userId: string): Promise<{ total: number; remaining: number }> {
    const [total, remaining] = await Promise.all([
      this.codes.count({ where: { userId } }),
      this.remaining(userId),
    ]);
    return { total, remaining };
  }
}
