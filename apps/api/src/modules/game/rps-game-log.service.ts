/* oxlint-disable no-await-in-loop -- `appendAll` writes in order deliberately:
   the log's whole value is that it says what happened first. */
/**
 * The immutable game log (`RPS-6`; PDD §9.2).
 *
 * Every commit, every reveal — accepted **and refused** — and every resolution
 * is appended here. A log that recorded only what succeeded could not answer
 * the question it exists for: *was this match fair?* A forged reveal is exactly
 * the entry somebody will want to see.
 *
 * ## Two methods, and that is the enforcement
 *
 * `append()` and `entriesFor()`. There is no update, no delete and no way to
 * reach the driver — `CassandraKeyspaceClient` deliberately does not expose a
 * client (P05), and every statement it runs is prepared and parameter-bound.
 * Cassandra has no triggers, so unlike `admin_audit` the immutability is not a
 * database guarantee; it is the absence of a code path, asserted by
 * `rps-game-log.test.ts`, plus role-scoped keyspace credentials.
 *
 * ## `seq` is assigned by the writer, under the game's lock
 *
 * A timestamp would collide: two commits inside one millisecond are ordinary,
 * and a log whose order is ambiguous is a log that cannot show who moved first.
 * The caller passes the next sequence number, which it holds because every
 * append happens inside the transaction that took `SELECT … FOR UPDATE` on the
 * game row.
 *
 * ## A failed append never fails the move
 *
 * The `user_audit_trail` rule: the log is written best-effort and its failure is
 * logged at `error`, because a Cassandra blip must not stop two people playing
 * a game, and the authoritative state is in PostgreSQL either way. The cost is
 * a gap in the log, which the `seq` column makes *visible* rather than silent.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { RpsCycleReason, RpsHandKind, RpsSeat } from '@jeiger/contracts';

import { CassandraService } from '../../infra/cassandra/cassandra.service.js';

/** What kind of thing happened. Closed, because the log is read by eye. */
export const RPS_LOG_KINDS = [
  'game_created',
  'cycle_opened',
  'commit',
  'reveal',
  'reveal_rejected',
  'cycle_resolved',
  'match_decided',
  'fallback',
  'cancelled',
] as const;
export type RpsLogKind = (typeof RPS_LOG_KINDS)[number];

export interface RpsLogEntry {
  readonly gameId: string;
  readonly seq: number;
  readonly kind: RpsLogKind;
  readonly cycleNo?: number | undefined;
  readonly seat?: RpsSeat | undefined;
  readonly actorId?: string | undefined;
  readonly commitHash?: string | undefined;
  readonly pick?: RpsHandKind | undefined;
  readonly nonce?: string | undefined;
  readonly outcome?: string | undefined;
  readonly reason?: RpsCycleReason | string | undefined;
  readonly detail?: string | undefined;
  readonly loggedAt?: Date | undefined;
}

const INSERT = `
  INSERT INTO rps_game_log (
    game_id, seq, logged_at, cycle_no, kind, seat, actor_id,
    commit_hash, pick, nonce, outcome, reason, detail
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const SELECT_BY_GAME = `
  SELECT game_id, seq, logged_at, cycle_no, kind, seat, actor_id,
         commit_hash, pick, nonce, outcome, reason, detail
    FROM rps_game_log
   WHERE game_id = ?
`;

@Injectable()
export class RpsGameLogService {
  private readonly logger = new Logger(RpsGameLogService.name);

  constructor(private readonly cassandra: CassandraService) {}

  /** Append one entry. Never throws: a log failure does not fail the move. */
  async append(entry: RpsLogEntry): Promise<void> {
    try {
      await this.cassandra
        .for('game')
        .execute(INSERT, [
          entry.gameId,
          entry.seq,
          entry.loggedAt ?? new Date(),
          entry.cycleNo ?? null,
          entry.kind,
          entry.seat ?? null,
          entry.actorId ?? null,
          entry.commitHash ?? null,
          entry.pick ?? null,
          entry.nonce ?? null,
          entry.outcome ?? null,
          entry.reason ?? null,
          entry.detail ?? null,
        ]);
    } catch (error) {
      this.logger.error(
        `rps_game_log append failed for game ${entry.gameId} seq ${String(entry.seq)}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Append several in order. Same best-effort posture. */
  async appendAll(entries: readonly RpsLogEntry[]): Promise<void> {
    for (const entry of entries) {
      await this.append(entry);
    }
  }

  /** The match, oldest first — the order the clustering key already gives. */
  async entriesFor(gameId: string): Promise<readonly Record<string, unknown>[]> {
    const result = await this.cassandra.for('game').execute(SELECT_BY_GAME, [gameId]);
    return result.rows as unknown as readonly Record<string, unknown>[];
  }
}
