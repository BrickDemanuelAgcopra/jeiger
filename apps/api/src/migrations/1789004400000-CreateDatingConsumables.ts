/**
 * Liked You, Notes, SuperSwipe, Spotlight and Discover (P68 · `DATE-5`,
 * `DATE-3`; PDD §10; ADR-076). Three tables, all `modules/dating`'s:
 *
 * - **`dating_like_signals`** — what a like carried: a SuperSwipe or a Note.
 *   One row per `(actor, target)`, beside the pair's `dating_swipes` like; a
 *   plain like has none. A Note carries its text and, optionally, the photo or
 *   prompt it answers (feature map §15 "on photo/prompt"), and nothing else
 *   may: `(kind = 'note') = (note_text IS NOT NULL)`, and an anchor comes whole
 *   or not at all. The live length limit is `messaging.note_max_length`; the
 *   CHECK is only the ceiling no configuration could exceed.
 * - **`dating_spotlights`** — one row per Spotlight window. A window bought
 *   while one runs starts when it ends (`spotlightWindow`), so windows of one
 *   person never overlap and "is this person spotlighted now" is one range
 *   probe.
 * - **`dating_discover_sets`** — the day's Recommended set per viewer, keyed by
 *   the Discover day (`discoverDayOf`), so the set is stable from one 09:00 to
 *   the next whatever the cache does, with the country it was drawn for so the
 *   warm-up job can draw tomorrow's the way a request would.
 *
 * No foreign keys into other modules' tables (the `dating_swipes` rule).
 */

import {
  DATING_LIKE_SIGNALS,
  DATING_NOTE_ANCHOR_KINDS,
  DATING_NOTE_HARD_MAX,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateDatingConsumables1789004400000 implements MigrationInterface {
  name = 'CreateDatingConsumables1789004400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE dating_like_signals (
        actor_id    uuid        NOT NULL,
        target_id   uuid        NOT NULL,
        kind        text        NOT NULL,
        note_text   text        NULL,
        anchor_kind text        NULL,
        anchor_id   text        NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (actor_id, target_id),
        CONSTRAINT dating_like_signals_not_self_check CHECK (actor_id <> target_id),
        CONSTRAINT dating_like_signals_kind_check CHECK (kind IN (${list(DATING_LIKE_SIGNALS)})),
        CONSTRAINT dating_like_signals_note_text_check
          CHECK ((kind = 'note') = (note_text IS NOT NULL)),
        CONSTRAINT dating_like_signals_note_length_check
          CHECK (note_text IS NULL OR char_length(note_text) BETWEEN 1 AND ${String(DATING_NOTE_HARD_MAX)}),
        CONSTRAINT dating_like_signals_anchor_whole_check
          CHECK ((anchor_kind IS NULL) = (anchor_id IS NULL)),
        CONSTRAINT dating_like_signals_anchor_note_only_check
          CHECK (anchor_kind IS NULL OR kind = 'note'),
        CONSTRAINT dating_like_signals_anchor_kind_check
          CHECK (anchor_kind IS NULL OR anchor_kind IN (${list(DATING_NOTE_ANCHOR_KINDS)}))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX dating_like_signals_target_idx ON dating_like_signals (target_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE dating_spotlights (
        id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id    uuid        NOT NULL,
        starts_at  timestamptz NOT NULL,
        ends_at    timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT dating_spotlights_window_check CHECK (ends_at > starts_at)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX dating_spotlights_user_idx ON dating_spotlights (user_id, ends_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX dating_spotlights_live_idx ON dating_spotlights (ends_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE dating_discover_sets (
        user_id       uuid        NOT NULL,
        day           date        NOT NULL,
        items         jsonb       NOT NULL,
        refreshes_at  timestamptz NOT NULL,
        -- The country the set was drawn for, so the warm-up job computes the
        -- same Discover day and region rules a request from that person would.
        country       char(2)     NULL,
        created_at    timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, day),
        CONSTRAINT dating_discover_sets_items_check CHECK (jsonb_typeof(items) = 'array')
      )
    `);
    await queryRunner.query(
      `CREATE INDEX dating_discover_sets_recent_idx ON dating_discover_sets (created_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE dating_discover_sets`);
    await queryRunner.query(`DROP TABLE dating_spotlights`);
    await queryRunner.query(`DROP TABLE dating_like_signals`);
  }
}
