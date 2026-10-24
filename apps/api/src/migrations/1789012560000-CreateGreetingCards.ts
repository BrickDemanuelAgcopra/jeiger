/**
 * TASK-176 · `EVT-17`: digital greeting cards (PRD §12 q1285; PDD §8.13).
 *
 * The invariants, each something the database holds:
 *
 *  1. Every catalogue is a `${list(X)}` CHECK — the status, the artwork, the
 *     palette, the font, the effect (`check-catalogues.test.ts` watches them).
 *  2. A colour is a preset **or** a custom hue (0–359), never both, never none.
 *  3. A token hash (SHA-256, 64 hex) exists exactly while the card is shared,
 *     and is unique — the link resolves to one card.
 *
 * `owner_user_id` names `users` without a foreign key, as the other
 * account-owned content tables do; erasure deletes the rows. Purely additive.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  GREETING_CARD_STATUSES,
  INVITATION_ART,
  INVITATION_EFFECTS,
  INVITATION_FONTS,
  INVITATION_PALETTES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateGreetingCards1789012560000 implements MigrationInterface {
  name = 'CreateGreetingCards1789012560000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE greeting_cards (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_user_id    uuid        NOT NULL,
        art              text        NULL,
        palette          text        NULL,
        custom_hue       int         NULL,
        font             text        NOT NULL,
        effect           text        NOT NULL,
        message          text        NOT NULL,
        to_name          text        NULL,
        from_name        text        NULL,
        status           text        NOT NULL DEFAULT 'draft',
        share_token_hash text        NULL,
        shared_at        timestamptz NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT greeting_cards_status_check CHECK (status IN (${list(GREETING_CARD_STATUSES)})),
        CONSTRAINT greeting_cards_art_check CHECK (art IN (${list(INVITATION_ART)})),
        CONSTRAINT greeting_cards_palette_check CHECK (palette IN (${list(INVITATION_PALETTES)})),
        CONSTRAINT greeting_cards_font_check CHECK (font IN (${list(INVITATION_FONTS)})),
        CONSTRAINT greeting_cards_effect_check CHECK (effect IN (${list(INVITATION_EFFECTS)})),
        CONSTRAINT greeting_cards_colour_check
          CHECK ((palette IS NULL) <> (custom_hue IS NULL)),
        CONSTRAINT greeting_cards_hue_check CHECK (custom_hue BETWEEN 0 AND 359),
        CONSTRAINT greeting_cards_share_check
          CHECK ((status = 'shared') = (share_token_hash IS NOT NULL)),
        CONSTRAINT greeting_cards_hash_check CHECK (share_token_hash ~ '^[0-9a-f]{64}$')
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX greeting_cards_share_token_idx ON greeting_cards (share_token_hash) ` +
        `WHERE share_token_hash IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX greeting_cards_owner_idx ON greeting_cards (owner_user_id, updated_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS greeting_cards`);
  }
}
