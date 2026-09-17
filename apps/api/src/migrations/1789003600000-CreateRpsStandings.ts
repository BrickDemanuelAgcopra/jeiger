/**
 * `RPS-7`'s read models — P64 · TASK-064 (feature map §13 "Game history,
 * stats, badges, leaderboard", §16 "RPS badges", §40 Games; ADR-072).
 *
 * Four tables, all `modules/game`'s, and one CHECK rewritten on a table that is
 * not:
 *
 * - **`rps_player_stats`** — one row per player, every figure *recomputed*
 *   from `rps_games` by `statsFromOutcomes` (never incremented, so the job
 *   can run twice). `played = wins + losses` is a CHECK because a row that
 *   disagreed with its own arithmetic could only come from a bug.
 * - **`rps_leaderboards`** and **`rps_leaderboard_entries`** — a board is
 *   (period, period key, region) and its entries hang off it `ON DELETE
 *   CASCADE`, so a rebuild deletes one board row and inserts the next set in
 *   one transaction and a reader never sees half a board. `region_key` is the
 *   ISO country, or `''` for the global board — a text column rather than a
 *   nullable one because a NULL cannot sit in a primary key and a board is
 *   identified by exactly those three.
 * - **`rps_cheat_reports`** — the feed §40's Games ▸ Cheat Reports lists.
 *   `UNIQUE (game_id, user_id, kind)` is what makes a rescan harmless: the
 *   scan reads the last `rps.stats_lookback_days` of games, and an overlap
 *   inserts nothing twice. `case_id` is the Trust & Safety case the finding was
 *   filed to — nullable, because filing can fail and the finding must not be
 *   lost with it. No foreign key reaches `cases` (module boundary).
 *
 * `user_badges_key_check` is rewritten from `BADGE_KEYS`, which now carries
 * the three `rps_*` keys. The original migration interpolated the catalogue
 * at *its* authoring time, so a database created then refuses a key the code
 * now awards; a database created fresh already has all nine. Dropping and
 * re-adding from the catalogue is right in both cases.
 *
 * `down()` restores the six-key CHECK and therefore **fails while an RPS badge
 * row exists** — the alternative, deleting the rows, is a decision a
 * migration may not take. The four tables are dropped outright: every row in
 * them is derived and the next job run recreates it.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BADGE_KEYS,
  LEADERBOARD_PERIODS,
  RPS_BADGE_KEYS,
  RPS_CHEAT_KINDS,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const PRE_P64_BADGE_KEYS = BADGE_KEYS.filter(
  (key) => !(RPS_BADGE_KEYS as readonly string[]).includes(key),
);

export class CreateRpsStandings1789003600000 implements MigrationInterface {
  name = 'CreateRpsStandings1789003600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE rps_player_stats (
        user_id         uuid        PRIMARY KEY,
        played          int         NOT NULL DEFAULT 0,
        wins            int         NOT NULL DEFAULT 0,
        losses          int         NOT NULL DEFAULT 0,
        forfeits_given  int         NOT NULL DEFAULT 0,
        forfeits_taken  int         NOT NULL DEFAULT 0,
        fallbacks       int         NOT NULL DEFAULT 0,
        current_streak  int         NOT NULL DEFAULT 0,
        best_streak     int         NOT NULL DEFAULT 0,
        last_played_at  timestamptz NULL,
        computed_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT rps_player_stats_nonnegative_check
          CHECK (played >= 0 AND wins >= 0 AND losses >= 0 AND forfeits_given >= 0
                 AND forfeits_taken >= 0 AND fallbacks >= 0 AND current_streak >= 0
                 AND best_streak >= 0),
        CONSTRAINT rps_player_stats_played_check CHECK (played = wins + losses),
        CONSTRAINT rps_player_stats_streak_check
          CHECK (current_streak <= best_streak AND best_streak <= wins)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE rps_leaderboards (
        period         text        NOT NULL,
        period_key     text        NOT NULL,
        region_key     text        NOT NULL DEFAULT '',
        computed_at    timestamptz NOT NULL DEFAULT now(),
        hidden_count   int         NOT NULL DEFAULT 0,
        eligible_count int         NOT NULL DEFAULT 0,
        CONSTRAINT rps_leaderboards_pkey PRIMARY KEY (period, period_key, region_key),
        CONSTRAINT rps_leaderboards_period_check CHECK (period IN (${list(LEADERBOARD_PERIODS)})),
        CONSTRAINT rps_leaderboards_counts_check CHECK (hidden_count >= 0 AND eligible_count >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE rps_leaderboard_entries (
        period        text        NOT NULL,
        period_key    text        NOT NULL,
        region_key    text        NOT NULL DEFAULT '',
        rank          int         NOT NULL,
        user_id       uuid        NOT NULL,
        wins          int         NOT NULL,
        played        int         NOT NULL,
        win_rate_pct  int         NOT NULL,
        CONSTRAINT rps_leaderboard_entries_pkey PRIMARY KEY (period, period_key, region_key, rank),
        CONSTRAINT rps_leaderboard_entries_board_fkey
          FOREIGN KEY (period, period_key, region_key)
          REFERENCES rps_leaderboards (period, period_key, region_key) ON DELETE CASCADE,
        CONSTRAINT rps_leaderboard_entries_user_unique UNIQUE (period, period_key, region_key, user_id),
        CONSTRAINT rps_leaderboard_entries_rank_check CHECK (rank > 0),
        CONSTRAINT rps_leaderboard_entries_figures_check
          CHECK (wins >= 0 AND played >= wins AND win_rate_pct BETWEEN 0 AND 100)
      )
    `);

    // "Where am I on this board?" — the viewer's own rank, and erasure.
    await queryRunner.query(
      `CREATE INDEX rps_leaderboard_entries_user_idx ON rps_leaderboard_entries (user_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE rps_cheat_reports (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        game_id      uuid        NOT NULL REFERENCES rps_games (id) ON DELETE CASCADE,
        user_id      uuid        NOT NULL,
        kind         text        NOT NULL,
        detail       text        NOT NULL,
        case_id      uuid        NULL,
        detected_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT rps_cheat_reports_kind_check CHECK (kind IN (${list(RPS_CHEAT_KINDS)})),
        CONSTRAINT rps_cheat_reports_detail_check CHECK (length(detail) BETWEEN 1 AND 500),
        CONSTRAINT rps_cheat_reports_unique UNIQUE (game_id, user_id, kind)
      )
    `);

    // The feed, newest first; and a player's findings, for erasure and the console.
    await queryRunner.query(
      `CREATE INDEX rps_cheat_reports_detected_idx ON rps_cheat_reports (detected_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX rps_cheat_reports_user_idx ON rps_cheat_reports (user_id)`,
    );

    // The history read: a player's games, newest decided first.
    await queryRunner.query(
      `CREATE INDEX rps_games_decided_idx ON rps_games (decided_at DESC) WHERE decided_at IS NOT NULL`,
    );

    await queryRunner.query(`ALTER TABLE user_badges DROP CONSTRAINT user_badges_key_check`);
    await queryRunner.query(
      `ALTER TABLE user_badges ADD CONSTRAINT user_badges_key_check CHECK (badge_key IN (${list(BADGE_KEYS)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE user_badges DROP CONSTRAINT user_badges_key_check`);
    // Fails while an `rps_*` badge row exists — deliberately. See the header.
    await queryRunner.query(
      `ALTER TABLE user_badges ADD CONSTRAINT user_badges_key_check CHECK (badge_key IN (${list(PRE_P64_BADGE_KEYS)}))`,
    );

    await queryRunner.query(`DROP INDEX IF EXISTS rps_games_decided_idx`);
    await queryRunner.query(`DROP TABLE IF EXISTS rps_cheat_reports`);
    await queryRunner.query(`DROP TABLE IF EXISTS rps_leaderboard_entries`);
    await queryRunner.query(`DROP TABLE IF EXISTS rps_leaderboards`);
    await queryRunner.query(`DROP TABLE IF EXISTS rps_player_stats`);
  }
}
