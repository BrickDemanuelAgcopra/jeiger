/**
 * TASK-172 · `EVT-15`: the Invitation Style of a Meetup Event and its
 * template library (PRD §12 q1261, q1272; PDD §8.13).
 *
 * Two tables, each catalogue a CHECK written from `@jeiger/contracts`
 * (`${list(X)}`, watched by `check-catalogues.test.ts`):
 *
 *  - `invitation_style_templates` — the library. Six occasions are seeded
 *    here, each with an original SVG artwork key (q1272: no stock images, no
 *    media rows); `category_id` is for an administrator's category templates,
 *    which categories being administrator data cannot be seeded.
 *  - `event_invitation_styles` — one row per event, its choice: a template,
 *    a poster upload, a preset colour **or** a custom hue (exactly one, a
 *    CHECK), a font and an effect.
 *
 * `poster_media_id` has no foreign key: `media` is the content module's
 * table, and the service checks the item is an approved poster an editor owns.
 * `category_id` names `categories` the same way. Purely additive.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  INVITATION_ART,
  INVITATION_EFFECTS,
  INVITATION_FONTS,
  INVITATION_MOODS,
  INVITATION_OCCASIONS,
  INVITATION_PALETTES,
  INVITATION_TEMPLATE_STATUSES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The six seeded templates (q1272): occasion, art, moods, colour, font, effect. */
const SEEDED = [
  ['birthday', 'balloons', ['festive', 'playful'], 'blush', 'friendly', 'confetti'],
  ['dinner', 'candles', ['elegant', 'cozy'], 'midnight', 'classic', 'sparkles'],
  ['picnic', 'blanket', ['calm', 'cozy'], 'mint', 'script', 'bubbles'],
  ['game_night', 'dice', ['playful', 'bold'], 'lilac', 'modern', 'confetti'],
  ['happy_hour', 'glasses', ['festive', 'bold'], 'sunset', 'friendly', 'bubbles'],
  ['product_launch', 'rocket', ['bold', 'elegant'], 'slate', 'modern', 'sparkles'],
] as const;

export class CreateInvitationStyles1789012510000 implements MigrationInterface {
  name = 'CreateInvitationStyles1789012510000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE invitation_style_templates (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        occasion     text        NOT NULL,
        category_id  uuid        NULL,
        moods        text[]      NOT NULL DEFAULT '{}',
        art          text        NOT NULL,
        palette      text        NOT NULL,
        font         text        NOT NULL,
        effect       text        NOT NULL,
        status       text        NOT NULL DEFAULT 'active',
        position     int         NOT NULL DEFAULT 0,
        created_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT invitation_style_templates_occasion_check
          CHECK (occasion IN (${list(INVITATION_OCCASIONS)})),
        CONSTRAINT invitation_style_templates_moods_check
          CHECK (moods <@ ARRAY[${list(INVITATION_MOODS)}]::text[]),
        CONSTRAINT invitation_style_templates_art_check CHECK (art IN (${list(INVITATION_ART)})),
        CONSTRAINT invitation_style_templates_palette_check
          CHECK (palette IN (${list(INVITATION_PALETTES)})),
        CONSTRAINT invitation_style_templates_font_check CHECK (font IN (${list(INVITATION_FONTS)})),
        CONSTRAINT invitation_style_templates_effect_check
          CHECK (effect IN (${list(INVITATION_EFFECTS)})),
        CONSTRAINT invitation_style_templates_status_check
          CHECK (status IN (${list(INVITATION_TEMPLATE_STATUSES)}))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX invitation_style_templates_active_idx
         ON invitation_style_templates (occasion, position) WHERE status = 'active'`,
    );

    await queryRunner.query(`
      CREATE TABLE event_invitation_styles (
        event_id         uuid        PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,
        template_id      uuid        NULL REFERENCES invitation_style_templates (id) ON DELETE SET NULL,
        poster_media_id  uuid        NULL,
        palette          text        NULL,
        custom_hue       int         NULL,
        font             text        NOT NULL,
        effect           text        NOT NULL,
        updated_by       uuid        NULL,
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT event_invitation_styles_colour_check
          CHECK ((palette IS NULL) <> (custom_hue IS NULL)),
        CONSTRAINT event_invitation_styles_palette_check
          CHECK (palette IS NULL OR palette IN (${list(INVITATION_PALETTES)})),
        CONSTRAINT event_invitation_styles_hue_check
          CHECK (custom_hue IS NULL OR custom_hue BETWEEN 0 AND 359),
        CONSTRAINT event_invitation_styles_font_check CHECK (font IN (${list(INVITATION_FONTS)})),
        CONSTRAINT event_invitation_styles_effect_check
          CHECK (effect IN (${list(INVITATION_EFFECTS)}))
      )
    `);

    for (const [index, [occasion, art, moods, palette, font, effect]] of SEEDED.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- six rows, in order
      await queryRunner.query(
        `INSERT INTO invitation_style_templates (occasion, art, moods, palette, font, effect, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [occasion, art, [...moods], palette, font, effect, index],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_invitation_styles`);
    await queryRunner.query(`DROP TABLE IF EXISTS invitation_style_templates`);
  }
}
