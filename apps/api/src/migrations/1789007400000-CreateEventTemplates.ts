/**
 * Event templates — P87b · TASK-087b (`EVT-10` "Pro templates"; feature map §11
 * row 13, §27 row 2; ADR-107).
 *
 * ## Tables
 *
 * | table | what one row is |
 * |---|---|
 * | `event_templates` | one organizer's named blueprint, and which version is current |
 * | `event_template_versions` | one saved body of one blueprint, never rewritten |
 * | `event_template_applications` | one event that was made from one version |
 *
 * ## Seven properties the database holds
 *
 * 1. **A template produces a kind an `events` row may actually be.**
 *    `CREATABLE_EVENT_TYPES` is `EVENT_TYPES` without `template`, because
 *    `template` is a capability name (`event_type_rules`) and not a kind of
 *    event. Written as the plain `col IN (${list(X)})` form so
 *    `test/quality/check-catalogues.test.ts` watches the catalogue (P86a).
 * 2. **`events.type` cannot be `template` either.** The same list, and this is
 *    the half that needs a migration rather than a new CHECK: `events_type_check`
 *    was written from `EVENT_TYPES` in P43 and a constraint is created once, so
 *    narrowing the catalogue alone would leave every database made before today
 *    with the wide rule and every fresh one with the narrow (P75, q652's
 *    sibling). Dropping and re-adding it is what makes the two agree.
 *    Nothing has ever written such a row — the kind had no service, no route
 *    and no DTO — so the re-add cannot fail on existing data.
 * 3. **A version is immutable and numbered from one.** `UNIQUE (template_id,
 *    version)` and `CHECK (version >= 1)`, `ai_prompts`' arrangement: an edit
 *    writes the next version and the old body stays readable. Unlike
 *    `notification_templates`, whose counter is enough because `admin_audit`
 *    holds every body an administrator ever saved, an organizer's edit writes
 *    no audit row — so this table *is* the history rather than a copy of one.
 * 4. **The current version exists.** `event_templates.version` is the sequence,
 *    bumped under the row lock every writer already takes (P58) rather than
 *    derived from a count of children, and a composite foreign key from the
 *    applications table pins `(template_id, version)` to a version that is
 *    really there.
 * 5. **A name is not blank**, and one account's names are its own to repeat or
 *    not — there is no unique index on `(owner_user_id, name)`, because two
 *    blueprints called "Quiz night" is an organizer's business and a 409 on a
 *    name is not a rule any document states.
 * 6. **An application names a real event**, and goes when the event does. The
 *    figure the consoles show is therefore *events made from this template that
 *    still exist*, which is the honest one: a draft the organizer deleted is
 *    not a use of the blueprint anybody can point at.
 * 7. **A template goes with its owner.** `ON DELETE CASCADE` from
 *    `event_templates` down, and the module's data-rights contributor deletes
 *    the parents — a blueprint is wholly one person's, unlike an event, which
 *    has other people on it and is released rather than removed.
 *
 * ## No foreign key to `users`
 *
 * `owner_user_id` and `created_by` name accounts `modules/identity` owns — the
 * P43 position for every table in this module.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { CREATABLE_EVENT_TYPES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateEventTemplates1789007400000 implements MigrationInterface {
  name = 'CreateEventTemplates1789007400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE event_templates (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_user_id   uuid        NULL,
        name            text        NOT NULL,
        produces_type   text        NOT NULL,
        version         int         NOT NULL DEFAULT 1,
        created_by      uuid        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_templates_type_check
          CHECK (produces_type IN (${list(CREATABLE_EVENT_TYPES)})),
        -- Property 4.
        CONSTRAINT event_templates_version_check CHECK (version >= 1),
        -- Property 5.
        CONSTRAINT event_templates_name_check CHECK (length(btrim(name)) > 0)
      )
    `);
    await queryRunner.query(`
      COMMENT ON TABLE event_templates IS
        'EVT-10 · a reusable event blueprint. Not an event: no date, no participants, no status.'
    `);
    // "My templates", newest first, and the cap count.
    await queryRunner.query(`
      CREATE INDEX event_templates_owner_idx
        ON event_templates (owner_user_id, created_at DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE event_template_versions (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        template_id  uuid        NOT NULL REFERENCES event_templates(id) ON DELETE CASCADE,
        version      int         NOT NULL,
        content      jsonb       NOT NULL,
        created_by   uuid        NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        -- Property 3.
        CONSTRAINT event_template_versions_version_check CHECK (version >= 1),
        CONSTRAINT event_template_versions_unique UNIQUE (template_id, version)
      )
    `);
    await queryRunner.query(`
      COMMENT ON TABLE event_template_versions IS
        'One saved body of one blueprint. Never rewritten: an edit writes the next version.'
    `);

    await queryRunner.query(`
      CREATE TABLE event_template_applications (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        template_id  uuid        NOT NULL REFERENCES event_templates(id) ON DELETE CASCADE,
        version      int         NOT NULL,
        event_id     uuid        NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        applied_by   uuid        NULL,
        applied_at   timestamptz NOT NULL DEFAULT now(),
        -- Property 4: the version it names is one that exists.
        CONSTRAINT event_template_applications_version_fk
          FOREIGN KEY (template_id, version)
          REFERENCES event_template_versions (template_id, version) ON DELETE CASCADE,
        -- Property 6: one event comes from one application of one template.
        CONSTRAINT event_template_applications_event_unique UNIQUE (event_id)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX event_template_applications_template_idx
        ON event_template_applications (template_id, applied_at DESC)
    `);

    // Property 2. `events_type_check` was written from `EVENT_TYPES` in P43.
    await queryRunner.query(`ALTER TABLE events DROP CONSTRAINT events_type_check`);
    await queryRunner.query(`
      ALTER TABLE events
        ADD CONSTRAINT events_type_check CHECK (type IN (${list(CREATABLE_EVENT_TYPES)}))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE events DROP CONSTRAINT events_type_check`);
    await queryRunner.query(`
      ALTER TABLE events
        ADD CONSTRAINT events_type_check
          CHECK (type IN (${list([...CREATABLE_EVENT_TYPES, 'template'])}))
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS event_template_applications`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_template_versions`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_templates`);
  }
}
