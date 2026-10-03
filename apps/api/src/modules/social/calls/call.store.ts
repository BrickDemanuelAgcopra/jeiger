/**
 * Every read and write of `calls` and `call_quality_reports` (TASK-104a ·
 * `SOC-3`). Nothing outside `calls/` calls it, and it reads no other module's
 * table.
 *
 * Every `UPDATE … RETURNING` goes through a CTE, because `manager.query` hands
 * back `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  CallEndReason,
  CallMedia,
  CallQualityBody,
  CallStatus,
  RtcProvider,
} from '@jeiger/contracts';

import { CallQualityReportRow, CallRow } from '../entities/call.entity.js';

export interface NewCall {
  /** Minted by the service before the row, because it names the call's Jitsi room. */
  readonly id: string;
  readonly conversationId: string;
  readonly callerId: string;
  readonly calleeId: string;
  readonly media: CallMedia;
  readonly provider: Exclude<RtcProvider, 'none'>;
  readonly callerCountry: string | null;
  readonly ringExpiresAt: Date;
  /** `busy` when the callee is already in a call: the row is born ended. */
  readonly busyAt: Date | null;
}

export interface CallMove {
  readonly status: CallStatus;
  readonly endReason?: CallEndReason;
  readonly answeredAt?: Date;
  readonly endsBy?: Date;
  readonly endedAt?: Date;
}

/** A keyset position in somebody's history: newest first. */
export interface CallCursor {
  readonly createdAt: Date;
  readonly id: string;
}

export interface CallFigures {
  readonly total: number;
  readonly live: number;
  readonly answered: number;
  readonly busy: number;
  readonly byEndReason: { endReason: CallEndReason; count: number }[];
  readonly byMedia: { media: CallMedia; count: number }[];
  readonly byCountry: { country: string | null; count: number }[];
  readonly medianDurationSeconds: number | null;
}

export interface QualityFigures {
  readonly reports: number;
  readonly rtt: { p50: number; p95: number } | null;
  readonly jitter: { p50: number; p95: number } | null;
  readonly loss: { p50: number; p95: number } | null;
  readonly relayedShare: number | null;
}

@Injectable()
export class CallStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /**
   * Both people's call locks, in a fixed order so two calls between the same
   * pair placed from either end cannot deadlock. Held to the transaction's
   * end; this is what "one live call per person" rests on.
   */
  async lockPeople(manager: EntityManager, a: string, b: string): Promise<void> {
    for (const id of [a, b].toSorted()) {
      // Sequential by design: the order is the deadlock rule.
      // eslint-disable-next-line no-await-in-loop
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `calls:person:${id}`,
      ]);
    }
  }

  async find(id: string, manager?: EntityManager): Promise<CallRow | null> {
    return this.manager(manager).findOne(CallRow, { where: { id } });
  }

  async findForUpdate(manager: EntityManager, id: string): Promise<CallRow | null> {
    return manager.findOne(CallRow, { where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  /** Whether this person is a party to any call that has not ended. */
  async hasLiveCall(manager: EntityManager, userId: string): Promise<boolean> {
    const rows: unknown[] = await manager.query(
      `SELECT 1 FROM calls
        WHERE status <> 'ended' AND (caller_id = $1 OR callee_id = $1)
        LIMIT 1`,
      [userId],
    );
    return rows.length > 0;
  }

  /** The live calls this person is a party to — settled on touch before a busy check. */
  async liveCallsOf(manager: EntityManager, userId: string): Promise<CallRow[]> {
    return manager
      .createQueryBuilder(CallRow, 'call')
      .setLock('pessimistic_write')
      .where(`call.status <> 'ended'`)
      .andWhere('(call.callerId = :userId OR call.calleeId = :userId)', { userId })
      .getMany();
  }

  /** Calls this person placed since an instant — the daily ceiling. */
  async placedSince(userId: string, since: Date, manager?: EntityManager): Promise<number> {
    const rows: { count: string }[] = await this.manager(manager).query(
      `SELECT count(*)::text AS count FROM calls WHERE caller_id = $1 AND created_at >= $2`,
      [userId, since],
    );
    return Number(rows[0]?.count ?? 0);
  }

  async insert(manager: EntityManager, call: NewCall): Promise<CallRow> {
    const row = manager.create(CallRow, {
      id: call.id,
      conversationId: call.conversationId,
      callerId: call.callerId,
      calleeId: call.calleeId,
      media: call.media,
      provider: call.provider,
      callerCountry: call.callerCountry,
      ringExpiresAt: call.ringExpiresAt,
      status: call.busyAt === null ? 'ringing' : 'ended',
      endReason: call.busyAt === null ? null : 'busy',
      endedAt: call.busyAt,
      answeredAt: null,
      endsBy: null,
      durationSeconds: null,
    });
    return manager.save(CallRow, row);
  }

  /** Apply a move the machine allowed. The caller holds the row lock. */
  async move(manager: EntityManager, call: CallRow, move: CallMove): Promise<CallRow> {
    const answeredAt = move.answeredAt ?? call.answeredAt;
    const endedAt = move.endedAt ?? null;
    const durationSeconds =
      move.status === 'ended' && answeredAt !== null && endedAt !== null
        ? Math.max(0, Math.round((endedAt.getTime() - answeredAt.getTime()) / 1000))
        : null;
    const rows: CallRawRow[] = await manager.query(
      `WITH moved AS (
         UPDATE calls
            SET status = $2,
                end_reason = $3,
                answered_at = $4,
                ends_by = $5,
                ended_at = $6,
                duration_seconds = $7,
                updated_at = now()
          WHERE id = $1
         RETURNING *
       )
       SELECT * FROM moved`,
      [
        call.id,
        move.status,
        move.endReason ?? null,
        answeredAt,
        move.endsBy ?? call.endsBy,
        endedAt,
        durationSeconds,
      ],
    );
    const moved = rows[0];
    if (moved === undefined) throw new Error(`call ${call.id} vanished under its own lock`);
    return fromRaw(moved);
  }

  /** A person's calls, newest first. */
  async history(userId: string, limit: number, after?: CallCursor): Promise<CallRow[]> {
    const query = this.dataSource.manager
      .createQueryBuilder(CallRow, 'call')
      .where('(call.callerId = :userId OR call.calleeId = :userId)', { userId })
      .orderBy('call.createdAt', 'DESC')
      .addOrderBy('call.id', 'DESC')
      .take(limit);
    if (after !== undefined) {
      query.andWhere('(call.createdAt, call.id) < (:createdAt, :id)', {
        createdAt: after.createdAt,
        id: after.id,
      });
    }
    return query.getMany();
  }

  /* ------------------------------------------------------------ quality */

  /** One measurement per party per call; a second one replaces the first. */
  async upsertQuality(callId: string, userId: string, body: CallQualityBody): Promise<void> {
    await this.dataSource.manager.query(
      `INSERT INTO call_quality_reports
         (call_id, user_id, rtt_ms, jitter_ms, packet_loss_pct, bitrate_kbps, setup_ms, relayed, reported_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (call_id, user_id) DO UPDATE SET
         rtt_ms = EXCLUDED.rtt_ms,
         jitter_ms = EXCLUDED.jitter_ms,
         packet_loss_pct = EXCLUDED.packet_loss_pct,
         bitrate_kbps = EXCLUDED.bitrate_kbps,
         setup_ms = EXCLUDED.setup_ms,
         relayed = EXCLUDED.relayed,
         reported_at = now()`,
      [
        callId,
        userId,
        body.rttMs ?? null,
        body.jitterMs ?? null,
        body.packetLossPct ?? null,
        body.bitrateKbps ?? null,
        body.setupMs ?? null,
        body.relayed ?? null,
      ],
    );
  }

  async qualityOf(callId: string): Promise<CallQualityReportRow[]> {
    return this.dataSource.manager.find(CallQualityReportRow, {
      where: { callId },
      order: { reportedAt: 'ASC' },
    });
  }

  /* ------------------------------------------------------------ figures */

  /** Every call placed since `since`, counted every way the console reads. */
  async figures(since: Date): Promise<CallFigures> {
    const m = this.dataSource.manager;
    const [totals, reasons, media, countries, median] = await Promise.all([
      m.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status <> 'ended')::int AS live,
                count(*) FILTER (WHERE answered_at IS NOT NULL)::int AS answered,
                count(*) FILTER (WHERE end_reason = 'busy')::int AS busy
           FROM calls WHERE created_at >= $1`,
        [since],
      ) as Promise<{ total: number; live: number; answered: number; busy: number }[]>,
      m.query(
        `SELECT end_reason, count(*)::int AS count FROM calls
          WHERE created_at >= $1 AND end_reason IS NOT NULL
          GROUP BY end_reason ORDER BY count DESC, end_reason`,
        [since],
      ) as Promise<{ end_reason: CallEndReason; count: number }[]>,
      m.query(
        `SELECT media, count(*)::int AS count FROM calls WHERE created_at >= $1
          GROUP BY media ORDER BY count DESC, media`,
        [since],
      ) as Promise<{ media: CallMedia; count: number }[]>,
      m.query(
        `SELECT caller_country AS country, count(*)::int AS count FROM calls
          WHERE created_at >= $1
          GROUP BY caller_country ORDER BY count DESC, caller_country NULLS LAST LIMIT 50`,
        [since],
      ) as Promise<{ country: string | null; count: number }[]>,
      m.query(
        `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_seconds) AS median
           FROM calls WHERE created_at >= $1 AND duration_seconds IS NOT NULL`,
        [since],
      ) as Promise<{ median: number | string | null }[]>,
    ]);
    const total = totals[0];
    const medianValue = median[0]?.median;
    return {
      total: total?.total ?? 0,
      live: total?.live ?? 0,
      answered: total?.answered ?? 0,
      busy: total?.busy ?? 0,
      byEndReason: reasons.map((row) => ({ endReason: row.end_reason, count: row.count })),
      byMedia: media.map((row) => ({ media: row.media, count: row.count })),
      byCountry: countries.map((row) => ({
        country: row.country === null ? null : row.country.trim(),
        count: row.count,
      })),
      medianDurationSeconds:
        medianValue === null || medianValue === undefined ? null : Number(medianValue),
    };
  }

  /** The measurements reported since `since`, as percentiles. */
  async qualityFigures(since: Date): Promise<QualityFigures> {
    const rows: QualityRawFigures[] = await this.dataSource.manager.query(
      `SELECT count(*)::int AS reports,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY rtt_ms) AS rtt50,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY rtt_ms) AS rtt95,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY jitter_ms) AS jit50,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY jitter_ms) AS jit95,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY packet_loss_pct) AS loss50,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY packet_loss_pct) AS loss95,
              count(relayed)::int AS relayed_known,
              count(*) FILTER (WHERE relayed)::int AS relayed_true
         FROM call_quality_reports WHERE reported_at >= $1`,
      [since],
    );
    const row = rows[0];
    return {
      reports: row?.reports ?? 0,
      rtt: pair(row?.rtt50, row?.rtt95),
      jitter: pair(row?.jit50, row?.jit95),
      loss: pair(row?.loss50, row?.loss95),
      relayedShare:
        row === undefined || row.relayed_known === 0 ? null : row.relayed_true / row.relayed_known,
    };
  }

  /* ------------------------------------------------------- data rights */

  async callsOf(userId: string): Promise<CallRow[]> {
    return this.dataSource.manager
      .createQueryBuilder(CallRow, 'call')
      .where('(call.callerId = :userId OR call.calleeId = :userId)', { userId })
      .orderBy('call.createdAt', 'DESC')
      .getMany();
  }

  async qualityReportsOf(userId: string): Promise<CallQualityReportRow[]> {
    return this.dataSource.manager.find(CallQualityReportRow, {
      where: { userId },
      order: { reportedAt: 'DESC' },
    });
  }

  /**
   * `AUTH-6`: forget one person. Their side of every call becomes `null` and
   * their measurements go; a live call is ended first, so no row says somebody
   * who no longer exists is still ringing.
   */
  async erase(userId: string): Promise<{ quality: number; calls: number }> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query(
        `UPDATE calls
            SET status = 'ended',
                end_reason = CASE WHEN status = 'ringing' THEN 'cancelled' ELSE 'hung_up' END,
                ended_at = now(),
                duration_seconds = CASE WHEN answered_at IS NULL THEN NULL
                  ELSE GREATEST(0, round(extract(epoch FROM now() - answered_at)))::int END,
                updated_at = now()
          WHERE status <> 'ended' AND (caller_id = $1 OR callee_id = $1)`,
        [userId],
      );
      const quality: { n: number }[] = await manager.query(
        `WITH gone AS (DELETE FROM call_quality_reports WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM gone`,
        [userId],
      );
      const calls: { n: number }[] = await manager.query(
        `WITH forgotten AS (
           UPDATE calls
              SET caller_id = CASE WHEN caller_id = $1 THEN NULL ELSE caller_id END,
                  callee_id = CASE WHEN callee_id = $1 THEN NULL ELSE callee_id END,
                  updated_at = now()
            WHERE caller_id = $1 OR callee_id = $1
           RETURNING 1
         )
         SELECT count(*)::int AS n FROM forgotten`,
        [userId],
      );
      return { quality: quality[0]?.n ?? 0, calls: calls[0]?.n ?? 0 };
    });
  }
}

/** A `calls` row as `RETURNING *` answers it. */
interface CallRawRow {
  id: string;
  conversation_id: string;
  caller_id: string | null;
  callee_id: string | null;
  media: CallMedia;
  status: CallStatus;
  end_reason: CallEndReason | null;
  provider: RtcProvider;
  caller_country: string | null;
  ring_expires_at: Date;
  answered_at: Date | null;
  ends_by: Date | null;
  ended_at: Date | null;
  duration_seconds: number | null;
  created_at: Date;
  updated_at: Date;
}

interface QualityRawFigures {
  reports: number;
  rtt50: unknown;
  rtt95: unknown;
  jit50: unknown;
  jit95: unknown;
  loss50: unknown;
  loss95: unknown;
  relayed_known: number;
  relayed_true: number;
}

/** A percentile pair, or `null` when nothing was measured. */
function pair(p50: unknown, p95: unknown): { p50: number; p95: number } | null {
  return p50 === null || p50 === undefined || p95 === null || p95 === undefined
    ? null
    : { p50: Number(p50), p95: Number(p95) };
}

function fromRaw(raw: CallRawRow): CallRow {
  return Object.assign(new CallRow(), {
    id: raw.id,
    conversationId: raw.conversation_id,
    callerId: raw.caller_id,
    calleeId: raw.callee_id,
    media: raw.media,
    status: raw.status,
    endReason: raw.end_reason,
    provider: raw.provider,
    callerCountry: raw.caller_country,
    ringExpiresAt: raw.ring_expires_at,
    answeredAt: raw.answered_at,
    endsBy: raw.ends_by,
    endedAt: raw.ended_at,
    durationSeconds: raw.duration_seconds,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  });
}
