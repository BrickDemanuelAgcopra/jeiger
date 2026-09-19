/**
 * `wallet_ledger` learns `revoke` (P78 · TASK-078; ADR-086 §5).
 *
 * A store refund of a pack takes back what is left of the purchase lot it paid
 * for — never more, so credits already spent stay spent. That is a negative
 * delta with a reason the P68 constraints did not name, and both constraints
 * that name the reasons are built from the live catalogue — the P75 rule: a
 * CHECK written from `${list(X)}` never widens on a database created earlier,
 * so a catalogue change is a migration that rewrites it.
 *
 * Its own file, beside `StoreBilling`, so a suite that applies the billing
 * tables need not apply the wallet's.
 */

import { WALLET_LEDGER_REASONS, WALLET_REASON_SIGN } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

/** The wallet reasons before this migration, for `down`. */
const PRE_P78_REASONS = WALLET_LEDGER_REASONS.filter((reason) => reason !== 'revoke');

async function writeWalletReasonChecks(
  queryRunner: QueryRunner,
  reasons: readonly (typeof WALLET_LEDGER_REASONS)[number][],
): Promise<void> {
  const credits = reasons.filter((reason) => WALLET_REASON_SIGN[reason] > 0);
  const debits = reasons.filter((reason) => WALLET_REASON_SIGN[reason] < 0);
  await queryRunner.query(`
    ALTER TABLE wallet_ledger
      DROP CONSTRAINT wallet_ledger_reason_check,
      DROP CONSTRAINT wallet_ledger_delta_sign_check,
      ADD CONSTRAINT wallet_ledger_reason_check CHECK (reason IN (${list(reasons)})),
      ADD CONSTRAINT wallet_ledger_delta_sign_check CHECK (
        (reason IN (${list(debits)}) AND delta < 0)
        OR (reason IN (${list(credits)}) AND delta > 0)
      )
  `);
}

export class WalletRevokeReason1789005910000 implements MigrationInterface {
  name = 'WalletRevokeReason1789005910000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeWalletReasonChecks(queryRunner, WALLET_LEDGER_REASONS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const revokes = (await queryRunner.query(
      `SELECT count(*)::int AS n FROM wallet_ledger WHERE reason = 'revoke'`,
    )) as { n: number }[];
    if ((revokes[0]?.n ?? 0) > 0) {
      // The ledger is append-only; its revoke rows cannot be removed to fit.
      throw new Error('Refusing to revert: wallet_ledger holds revoke rows.');
    }
    await writeWalletReasonChecks(queryRunner, PRE_P78_REASONS);
  }
}
