/**
 * The rows behind Liked You, Notes, SuperSwipe, Spotlight and Discover
 * (P68 · `DATE-5`, `DATE-3`; ADR-076 §6–§8).
 *
 * A signal is written in the transaction that writes its like, under the
 * swipe store's actor and pair locks (`SwipeService`'s order), so "the like
 * and what it carried" is never half a row. A Spotlight window is written
 * under the actor lock, which is what keeps one person's windows from
 * overlapping when two credits are spent at once. A Discover set is written
 * with `ON CONFLICT DO NOTHING` and read back, so two replicas building the
 * same day's set agree on the first one written.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { DatingLikeSignal, DatingNoteAnchor } from '@jeiger/contracts';

export interface StoredSignal {
  readonly kind: DatingLikeSignal;
  readonly noteText: string | null;
  readonly anchor: DatingNoteAnchor | null;
  readonly createdAt: Date;
}

/** One live like on the viewer that the viewer has not answered. */
export interface IncomingLike {
  readonly likerId: string;
  readonly likedAt: Date;
  readonly signal: StoredSignal | null;
}

export interface SpotlightWindow {
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export interface DiscoverItem {
  readonly userId: string;
  readonly distanceKm: number | null;
}

export interface StoredDiscoverSet {
  readonly day: string;
  readonly items: readonly DiscoverItem[];
  readonly refreshesAt: Date;
}

interface SignalRecord {
  kind: DatingLikeSignal;
  note_text: string | null;
  anchor_kind: 'photo' | 'prompt' | null;
  anchor_id: string | null;
  created_at: Date;
}

@Injectable()
export class DatingConsumablesStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /* ---------------------------------------------------------------- signals */

  async signalOf(
    actorId: string,
    targetId: string,
    manager?: EntityManager,
  ): Promise<StoredSignal | null> {
    const rows = await (manager ?? this.dataSource).query<SignalRecord[]>(
      `SELECT kind, note_text, anchor_kind, anchor_id, created_at FROM dating_like_signals
        WHERE actor_id = $1 AND target_id = $2`,
      [actorId, targetId],
    );
    const row = rows[0];
    return row === undefined ? null : toSignal(row);
  }

  /** Write what a like carried. Only ever after `signalDecision` answered `write`, under both locks. */
  async insertSignal(
    manager: EntityManager,
    input: {
      readonly actorId: string;
      readonly targetId: string;
      readonly kind: DatingLikeSignal;
      readonly noteText: string | null;
      readonly anchor: DatingNoteAnchor | null;
      readonly at: Date;
    },
  ): Promise<void> {
    // A pass that was backtracked and then SuperSwiped reuses the pair; a
    // stale signal from an older like cannot exist (a like is never undone),
    // so the upsert only ever replaces a row whose like is gone with the pair.
    await manager.query(
      `INSERT INTO dating_like_signals (actor_id, target_id, kind, note_text, anchor_kind, anchor_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (actor_id, target_id) DO UPDATE
         SET kind = EXCLUDED.kind, note_text = EXCLUDED.note_text,
             anchor_kind = EXCLUDED.anchor_kind, anchor_id = EXCLUDED.anchor_id,
             created_at = EXCLUDED.created_at`,
      [
        input.actorId,
        input.targetId,
        input.kind,
        input.noteText,
        input.anchor?.kind ?? null,
        input.anchor?.id ?? null,
        input.at,
      ],
    );
  }

  /**
   * Live likes on `viewerId` from people the viewer holds no live swipe on —
   * Liked You's population, newest first, with what each like carried. A
   * mutual like is a match (P67) and leaves the grid because the viewer's own
   * like answers it.
   */
  async incomingLikes(viewerId: string, limit: number): Promise<IncomingLike[]> {
    const rows = await this.dataSource.query<
      ({ actor_id: string; liked_at: Date } & Partial<SignalRecord>)[]
    >(
      `SELECT s.actor_id, s.created_at AS liked_at,
              g.kind, g.note_text, g.anchor_kind, g.anchor_id, g.created_at
         FROM dating_swipes s
         LEFT JOIN dating_like_signals g
                ON g.actor_id = s.actor_id AND g.target_id = s.target_id
        WHERE s.target_id = $1 AND s.action = 'like' AND s.undone_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM dating_swipes r
             WHERE r.actor_id = $1 AND r.target_id = s.actor_id AND r.undone_at IS NULL
          )
        ORDER BY s.created_at DESC, s.actor_id
        LIMIT $2`,
      [viewerId, limit],
    );
    return rows.map((row) => ({
      likerId: row.actor_id,
      likedAt: row.liked_at,
      signal:
        row.kind === undefined || row.kind === null
          ? null
          : toSignal({
              kind: row.kind,
              note_text: row.note_text ?? null,
              anchor_kind: row.anchor_kind ?? null,
              anchor_id: row.anchor_id ?? null,
              created_at: row.created_at ?? row.liked_at,
            }),
    }));
  }

  /* ------------------------------------------------------------- spotlights */

  /** The end of the person's latest window, running or queued. Under the actor lock. */
  async latestSpotlightEnd(manager: EntityManager, userId: string): Promise<Date | null> {
    const rows = await manager.query<{ ends_at: Date }[]>(
      `SELECT max(ends_at) AS ends_at FROM dating_spotlights WHERE user_id = $1`,
      [userId],
    );
    return rows[0]?.ends_at ?? null;
  }

  async insertSpotlight(
    manager: EntityManager,
    userId: string,
    window: SpotlightWindow,
    at: Date,
    /** TASK-092g · a boost pack's own multiplier; `null` is the viewer's region's. */
    multiplier: number | null = null,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO dating_spotlights (user_id, starts_at, ends_at, created_at, multiplier)
       VALUES ($1, $2, $3, $4, $5)`,
      [userId, window.startsAt, window.endsAt, at, multiplier],
    );
  }

  /** The window running now or the next one queued, whichever comes first. */
  async currentSpotlight(userId: string, now: Date): Promise<SpotlightWindow | null> {
    const rows = await this.dataSource.query<{ starts_at: Date; ends_at: Date }[]>(
      `SELECT starts_at, ends_at FROM dating_spotlights
        WHERE user_id = $1 AND ends_at > $2
        ORDER BY starts_at LIMIT 1`,
      [userId, now],
    );
    const row = rows[0];
    return row === undefined ? null : { startsAt: row.starts_at, endsAt: row.ends_at };
  }

  /** Which of `userIds` are inside a live window at `now`. */
  async spotlightedAmong(userIds: readonly string[], now: Date): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `SELECT DISTINCT user_id FROM dating_spotlights
        WHERE user_id = ANY($1::uuid[]) AND starts_at <= $2 AND ends_at > $2`,
      [[...userIds], now],
    );
    return new Set(rows.map((row) => row.user_id));
  }

  /**
   * TASK-092g · the live windows among `userIds` that were bought from a boost
   * pack with its own multiplier — the rest rank at the viewer's region's.
   */
  async spotlightMultipliersAmong(
    userIds: readonly string[],
    now: Date,
  ): Promise<Map<string, number>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.dataSource.query<{ user_id: string; multiplier: string }[]>(
      `SELECT user_id, max(multiplier)::text AS multiplier FROM dating_spotlights
        WHERE user_id = ANY($1::uuid[]) AND starts_at <= $2 AND ends_at > $2
          AND multiplier IS NOT NULL
        GROUP BY user_id`,
      [[...userIds], now],
    );
    return new Map(rows.map((row) => [row.user_id, Number(row.multiplier)]));
  }

  /* --------------------------------------------------------------- discover */

  async discoverSet(userId: string, day: string): Promise<StoredDiscoverSet | null> {
    const rows = await this.dataSource.query<
      { day: string; items: DiscoverItem[]; refreshes_at: Date }[]
    >(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, items, refreshes_at
         FROM dating_discover_sets WHERE user_id = $1 AND day = $2::date`,
      [userId, day],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : { day: row.day, items: row.items, refreshesAt: row.refreshes_at };
  }

  /** Write the day's set unless one exists, and answer the one that does. */
  async saveDiscoverSet(
    userId: string,
    set: StoredDiscoverSet,
    country: string | null,
    at: Date,
  ): Promise<StoredDiscoverSet> {
    await this.dataSource.query(
      `INSERT INTO dating_discover_sets (user_id, day, items, refreshes_at, country, created_at)
       VALUES ($1, $2::date, $3::jsonb, $4, $5, $6)
       ON CONFLICT (user_id, day) DO NOTHING`,
      [userId, set.day, JSON.stringify(set.items), set.refreshesAt, country, at],
    );
    return (await this.discoverSet(userId, set.day)) ?? set;
  }

  /**
   * People who opened Discover since `since`, by id after `after`, each with
   * the country of their latest set — the warm-up's walk.
   */
  async recentDiscoverUsers(
    since: Date,
    after: string | null,
    limit: number,
  ): Promise<{ userId: string; country: string | null }[]> {
    const rows = await this.dataSource.query<{ user_id: string; country: string | null }[]>(
      `SELECT DISTINCT ON (user_id) user_id, country FROM dating_discover_sets
        WHERE created_at >= $1 AND ($2::uuid IS NULL OR user_id > $2::uuid)
        ORDER BY user_id, created_at DESC LIMIT $3`,
      [since, after, limit],
    );
    return rows.map((row) => ({ userId: row.user_id, country: row.country }));
  }

  /** Sets for days before `day` — history nobody reads. */
  async pruneDiscoverSetsBefore(day: string): Promise<number> {
    const rows = await this.dataSource.query<{ n: string }[]>(
      `WITH gone AS (DELETE FROM dating_discover_sets WHERE day < $1::date RETURNING 1)
       SELECT count(*)::text AS n FROM gone`,
      [day],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /* ------------------------------------------------------------ data rights */

  /** `AUTH-6`: both seats of every signal, the person's windows and sets. */
  async eraseFor(userId: string): Promise<Record<string, number>> {
    const count = async (sql: string): Promise<number> => {
      const rows = await this.dataSource.query<{ n: string }[]>(sql, [userId]);
      return Number(rows[0]?.n ?? 0);
    };
    return {
      dating_like_signals: await count(
        `WITH gone AS (DELETE FROM dating_like_signals WHERE actor_id = $1 OR target_id = $1 RETURNING 1)
         SELECT count(*)::text AS n FROM gone`,
      ),
      dating_spotlights: await count(
        `WITH gone AS (DELETE FROM dating_spotlights WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::text AS n FROM gone`,
      ),
      dating_discover_sets: await count(
        `WITH gone AS (DELETE FROM dating_discover_sets WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::text AS n FROM gone`,
      ),
    };
  }

  /** `AUTH-6` export: the signals the person *sent* and their Spotlight windows — never who noted them. */
  async exportFor(userId: string): Promise<Record<string, unknown>> {
    const signals = await this.dataSource.query<(SignalRecord & { target_id: string })[]>(
      `SELECT target_id, kind, note_text, anchor_kind, anchor_id, created_at
         FROM dating_like_signals WHERE actor_id = $1 ORDER BY created_at DESC LIMIT 5000`,
      [userId],
    );
    const spotlights = await this.dataSource.query<{ starts_at: Date; ends_at: Date }[]>(
      `SELECT starts_at, ends_at FROM dating_spotlights WHERE user_id = $1 ORDER BY starts_at DESC LIMIT 5000`,
      [userId],
    );
    return {
      likeSignals: signals.map((row) => serialiseSignal(row.target_id, toSignal(row))),
      spotlights: spotlights.map((row) => ({
        startsAt: row.starts_at.toISOString(),
        endsAt: row.ends_at.toISOString(),
      })),
    };
  }
}

function toSignal(row: SignalRecord): StoredSignal {
  return {
    kind: row.kind,
    noteText: row.note_text,
    anchor:
      row.anchor_kind === null || row.anchor_id === null
        ? null
        : { kind: row.anchor_kind, id: row.anchor_id },
    createdAt: row.created_at,
  };
}

function serialiseSignal(targetId: string, signal: StoredSignal): Record<string, unknown> {
  return {
    targetId,
    kind: signal.kind,
    note: signal.noteText,
    anchor: signal.anchor,
    createdAt: signal.createdAt.toISOString(),
  };
}
