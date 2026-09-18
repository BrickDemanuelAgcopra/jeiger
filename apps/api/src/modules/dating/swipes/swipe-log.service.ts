/**
 * `swipe_actions` and `swipes_by_target` — the append-only history
 * (P66 · `DATE-1`; PDD §10 "append to Cassandra `swipe_actions`"; ADR-074 §1).
 *
 * Two methods, both reads or appends. There is no update and no delete here,
 * and `test/modules/dating/swipe-log.test.ts` greps the module to keep it so:
 * in Cassandra an INSERT at an existing key is an upsert, so "append-only" is
 * a property of the code, not of the store (the P58 rule), and the server-side
 * `now()` timeuuid is what keeps two appends from sharing a key.
 *
 * `append` never throws. The PostgreSQL row has already committed when it is
 * called, so the state is the truth and this is the record of it; a Cassandra
 * blip is logged at `error` and the swipe stands (`ActivityTrailService`'s
 * posture). The one delete the tables ever see is `AUTH-6` erasure, in
 * `DatingDataRightsContributor`, by full primary key.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { SwipeLogKind } from '@jeiger/contracts';

import { CassandraService } from '../../../infra/cassandra/cassandra.service.js';

export interface SwipeLogEntry {
  readonly actorId: string;
  readonly targetId: string;
  readonly kind: SwipeLogKind;
  /** ISO-3166-1 alpha-2 the swipe was made from, or `null`. Never an address. */
  readonly region: string | null;
  readonly at: Date;
}

export interface SwipeHistoryEntry {
  readonly at: string;
  readonly targetId: string;
  readonly kind: string;
}

/** Most recent entries an export carries. */
const EXPORT_LIMIT = 5_000;

/**
 * The one `timeuuid` both rows share.
 *
 * `now()` inside a batch is evaluated **per statement** — Cassandra 5.0.9
 * answered two different ids for two statements in one unlogged batch
 * (PRD §12 q380) — so a row written with `now()` in each table can never be
 * found through the other. The id is minted once with the `MessageStore`
 * round trip and bound to both, which is what lets `AUTH-6` erasure delete a
 * `swipe_actions` row by the key `swipes_by_target` names.
 */
const MINT_ID = 'SELECT now() AS id FROM system.local';

@Injectable()
export class SwipeLogService {
  private readonly logger = new Logger(SwipeLogService.name);

  constructor(private readonly cassandra: CassandraService) {}

  /** Two rows sharing one id, in one unlogged batch. Logs and returns on failure. */
  async append(entry: SwipeLogEntry): Promise<void> {
    try {
      const core = this.cassandra.for('core');
      const minted = await core.firstRow(MINT_ID);
      const actionId = minted?.get('id');
      if (actionId === undefined || actionId === null) {
        throw new Error('Cassandra did not return a timeuuid for the swipe.');
      }
      await core.batch([
        {
          query: `INSERT INTO swipe_actions (actor_id, ts, action_id, target_id, action, region)
                  VALUES (?, ?, ?, ?, ?, ?)`,
          params: [entry.actorId, entry.at, actionId, entry.targetId, entry.kind, entry.region],
        },
        {
          query: `INSERT INTO swipes_by_target (target_id, ts, action_id, actor_id, action)
                  VALUES (?, ?, ?, ?, ?)`,
          params: [entry.targetId, entry.at, actionId, entry.actorId, entry.kind],
        },
      ]);
    } catch (error) {
      this.logger.error(
        `could not append a ${entry.kind} to swipe_actions for ${entry.actorId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** The person's own history, newest first — the `AUTH-6` export. Never who swiped on them. */
  async historyOf(actorId: string): Promise<SwipeHistoryEntry[]> {
    const rows = await this.cassandra
      .for('core')
      .rows(`SELECT ts, target_id, action FROM swipe_actions WHERE actor_id = ? LIMIT ?`, [
        actorId,
        EXPORT_LIMIT,
      ]);
    return rows.map((row) => {
      const at = row.get('ts');
      return {
        at: (at instanceof Date ? at : new Date(0)).toISOString(),
        targetId: String(row.get('target_id')),
        kind: String(row.get('action')),
      };
    });
  }
}
