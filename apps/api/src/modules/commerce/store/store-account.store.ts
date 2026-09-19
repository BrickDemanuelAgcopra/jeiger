/**
 * The only code that reads or writes `store_accounts` (P78).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

@Injectable()
export class StoreAccountStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * The account's token, minted on first ask. `ON CONFLICT DO NOTHING` then a
   * read, so two first asks at once answer the same token.
   */
  async tokenFor(userId: string): Promise<string> {
    await this.dataSource.query(
      `INSERT INTO store_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );
    const rows = await this.dataSource.query<{ app_account_token: string }[]>(
      `SELECT app_account_token FROM store_accounts WHERE user_id = $1`,
      [userId],
    );
    const row = rows[0];
    if (row === undefined) throw new Error(`store_accounts has no row for ${userId}`);
    return row.app_account_token;
  }

  /** The account a token belongs to, or `null`. A malformed token is simply nobody's. */
  async userFor(token: string): Promise<string | null> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(token)) {
      return null;
    }
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `SELECT user_id FROM store_accounts WHERE app_account_token = $1`,
      [token.toLowerCase()],
    );
    return rows[0]?.user_id ?? null;
  }

  /** `AUTH-6`: the binding goes; the purchases it bound stay as the ledger's. */
  async eraseFor(userId: string): Promise<number> {
    const rows = await this.dataSource.query<unknown[]>(
      // A CTE: a bare `DELETE … RETURNING` through `query` answers `[rows, count]` (P50).
      `WITH gone AS (DELETE FROM store_accounts WHERE user_id = $1 RETURNING user_id)
       SELECT user_id FROM gone`,
      [userId],
    );
    return rows.length;
  }
}
