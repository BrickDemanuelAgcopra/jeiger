/**
 * `event_drafts` — the pre-fill behind `HOME-4` (P23 · TASK-023, PDD §7 step 5).
 *
 * > "`create_event` returns a pre-filled draft: `POST /events/drafts
 * > { fromProductId, type }` → server seeds `event_themes` and returns the
 * > draft ID; client navigates to the event form."
 *
 * ## One small table rather than an `events` row, and that is the decision
 *
 * PDD §5.2 gives `events` fifteen columns and PDD §8.1 gives it a six-state
 * machine; both are P43's, and `event_themes` is keyed by an event that does
 * not exist until the form is submitted. A `Draft`-state `events` row written
 * here would be a state P43 has to inherit without having designed it — with
 * no title, no start, no organiser decision — and every one of P43's
 * transitions would then need a clause for "the ones the feed made".
 *
 * So the pre-fill is its own row with its own lifetime, and P43 reads one,
 * writes the `events` and `event_themes` rows from it, and stamps
 * `converted_event_id`. The `event.created_from_product_id` column PDD §5.2
 * already names is where the provenance ends up.
 *
 * ## Five properties this establishes
 *
 * 1. **A tap is idempotent.** `UNIQUE (created_by, from_product_id, type)
 *    WHERE converted_event_id IS NULL`. Opening the Create Event menu twice on
 *    one card is one person meaning one thing, and the row is a *pre-fill* —
 *    it holds nothing the second tap could have changed. Without this, a
 *    double-tap, a retried request or an impatient reload each leaves a row
 *    nobody will ever open, and the table grows with the feed's traffic rather
 *    than with anybody's intent.
 *
 *    Partial on `converted_event_id IS NULL` so that converting a draft frees
 *    the slot: somebody who ran a Date Event from a product in March may run
 *    another from the same product in April.
 *
 * 2. **A draft has at least one theme.** `CHECK (cardinality(theme_product_ids)
 *    >= 1)`. The whole point of the row is the Theme it carries; an empty one
 *    is an event form with nothing pre-filled, which is the plain
 *    `/events/new` route.
 *
 *    **`cardinality`, not `array_length`** — and the difference is the whole
 *    constraint. `array_length('{}', 1)` is `NULL`, not `0`, so
 *    `array_length(…) >= 1` evaluates to `NULL` on exactly the row it is meant
 *    to refuse; a `CHECK` treats `NULL` as satisfied, and the constraint would
 *    accept every empty array while looking correct. `cardinality` answers `0`.
 *    Found by the integration suite, which is why the empty-array case is a
 *    test rather than an assumption.
 *
 * 3. **The originating product is one of the themes.** Enforced in
 *    `EventDraftService` rather than here, because it is an `= ANY` over an
 *    array column that a `CHECK` can express but that P43 will need to relax
 *    the moment an organiser removes the first theme in the form. Recorded so
 *    the absence is a decision.
 *
 * 4. **The type is one of two.** `CHECK (type IN ('meetup', 'date'))`, written
 *    from `EVENT_DRAFT_TYPES` — the catalogue, never a hand-typed list.
 *
 * 5. **A converted draft is not deleted.** `converted_event_id` is stamped and
 *    the row stays, so "which card did this event come from" is answerable
 *    after the fact — `HOME-6` asks for events per product, and P43's
 *    `events.created_from_product_id` is the other half of the same question.
 *
 * ## No foreign key to `users`, and none to `products` or `businesses`
 *
 * `created_by` is an account id, and a `REFERENCES users` would make an
 * erasure's deletion order the database's decision rather than
 * `ErasureService`'s — which deletes PostgreSQL **last**, deliberately, so a
 * failure leaves an account that is still findable. `collections`, `reviews`,
 * `media`, `profiles` and `businesses` all take the same position;
 * `EventDraftDataRightsContributor` is what actually removes these rows.
 *
 * `from_product_id`, `theme_product_ids` and `venue_business_id` point at
 * `modules/business`' tables, and a foreign key from this module to those would
 * be the coupling CLAUDE.md's module rule forbids expressed in the schema
 * instead of in code. A draft naming a product that has since been archived is
 * a stale pre-fill, which P43 resolves when it converts — the same posture
 * `collection_items` and `reviews` already take toward the entities they name.
 *
 * **Nothing is seeded**, and there is no `event.draft_*` config row: no
 * document states how long a half-finished pre-fill lives, and P43 owns the
 * lifecycle it belongs to. PRD §12 question 81.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { EVENT_DRAFT_TYPES } from '@jeiger/contracts';

/** `'meetup', 'date'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateEventDrafts1789001600000 implements MigrationInterface {
  name = 'CreateEventDrafts1789001600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE event_drafts (
        id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        created_by          uuid        NOT NULL,
        type                text        NOT NULL,
        from_product_id     uuid        NOT NULL,
        theme_product_ids   uuid[]      NOT NULL DEFAULT '{}'::uuid[],
        venue_business_id   uuid,
        category_id         uuid,
        currency            text        NOT NULL,
        converted_event_id  uuid,
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now(),
        -- Property 4.
        CONSTRAINT event_drafts_type_check CHECK (type IN (${list(EVENT_DRAFT_TYPES)})),
        -- Property 2. cardinality, never array_length: see the header.
        CONSTRAINT event_drafts_themes_check CHECK (cardinality(theme_product_ids) >= 1),
        CONSTRAINT event_drafts_currency_check CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);

    // Property 1. Partial, so converting a draft frees the slot.
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_drafts_open_unique
        ON event_drafts (created_by, from_product_id, type)
        WHERE converted_event_id IS NULL
    `);

    // "My unfinished drafts", newest first — the only list route this table has.
    await queryRunner.query(`
      CREATE INDEX event_drafts_owner_created_idx
        ON event_drafts (created_by, created_at DESC)
    `);

    // P43's read: everything still waiting to become an event.
    await queryRunner.query(`
      CREATE INDEX event_drafts_unconverted_idx
        ON event_drafts (created_at)
        WHERE converted_event_id IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_drafts`);
  }
}
