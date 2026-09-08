/**
 * The vocabulary tables — `TAX-1`..`TAX-4` and `PROF-3` (PDD §4 `taxonomy`,
 * §4 `profile`, §5.2 `profile_fields`, feature map §2, §3, §35).
 *
 * Ten tables and nothing that consumes them. `businesses.category_id` (P19),
 * `events`' topics (P43) and `profile_field_values` (P18) are the readers, and
 * each arrives with the module that owns it.
 *
 * Six properties the database establishes and the application could not:
 *
 * 1. **A child category shares its parent's kind.** `TAX-1` is one hierarchy
 *    over four kinds, so a *Restaurants* subtree under a `business` root must
 *    not acquire an `event` child — every consumer filters by kind and would
 *    silently stop seeing it. A trigger, not a CHECK, because the rule reads
 *    another row.
 *
 * 2. **A category cannot be its own ancestor.** Unlike `locations`, whose ranked
 *    tiers make a cycle arithmetically impossible, a category tree is
 *    homogeneous — so the trigger walks the chain. `CategoryUpdateSchema`
 *    refuses to re-parent at all, which means the walk only ever runs on an
 *    insert; it is here for anything that reaches the table another way.
 *
 * 3. **`(parent_id, slug)` is unique with `NULLS NOT DISTINCT`.** Without the
 *    modifier two roots could share a slug, because PostgreSQL treats NULL
 *    parents as distinct, and `/c/food` would have two answers. Scoped by kind
 *    as well, so a `business` root and a `product` root may both be `food` —
 *    they are different URL spaces.
 *
 * 4. **A merged topic names what absorbed it, and only a merged one does.** The
 *    equivalence is a CHECK, so the "a stored `topic_id` always resolves"
 *    property cannot be broken by a write that skipped the service.
 *
 * 5. **A topic is attached to an entity at most once.**
 *    `UNIQUE (topic_id, entity_type, entity_id)` is what makes a merge's
 *    de-duplication a defined outcome rather than a constraint violation.
 *
 * 6. **`admin_audit` covers every write here**, which is P07's trigger and
 *    needs nothing from this file — but the audit is why `updated_by` is on the
 *    two tables an administrator flips most often.
 *
 * **What is seeded, and what is deliberately not.** `attribute_groups` gets the
 * eleven families `TAX-3` names and `profile_fields` gets the thirty rows
 * feature map §2 names, because both are enumerated by a requirement. Their
 * *contents* are not: no document writes a single interest, prompt, gender or
 * amenity, so `catalog_items`, `attributes` and `attribute_options` ship empty
 * and an administrator writes them — the posture `notification_templates` takes.
 * `categories`, `topics` and `category_feature_eligibility` ship empty too, and
 * the last of those is what makes this migration a no-op for `can()`: with no
 * rows, no category restricts any capability.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  ATTRIBUTE_TYPES,
  CATEGORY_KINDS,
  CONTENT_CATALOGS,
  PROFILE_FIELD_TYPES,
  PROFILE_FIELD_VISIBILITIES,
  TAXONOMY_STATUSES,
  TOPIC_ENTITY_TYPES,
  TOPIC_STATUSES,
} from '@jeiger/contracts';

import { insertAttributeGroupDefaults } from '../modules/taxonomy/seed/attribute-group-defaults.js';
import { insertProfileFieldDefaults } from '../modules/profile/seed/profile-field-defaults.js';

/** `'active', 'disabled'` — written from the catalogue so the two cannot drift. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const SLUG_PATTERN = '^[a-z0-9][a-z0-9-]*$';
const KEY_PATTERN = '^[a-z0-9][a-z0-9_]*$';

export class CreateTaxonomyAndCatalogs1789000900000 implements MigrationInterface {
  name = 'CreateTaxonomyAndCatalogs1789000900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------------ categories */

    await queryRunner.query(`
      CREATE TABLE categories (
        id         uuid        NOT NULL DEFAULT gen_random_uuid(),
        kind       text        NOT NULL,
        parent_id  uuid,
        name       text        NOT NULL,
        slug       text        NOT NULL,
        icon       text,
        image_url  text,
        synonyms   text[]      NOT NULL DEFAULT '{}',
        seo_json   jsonb       NOT NULL DEFAULT '{}'::jsonb,
        status     text        NOT NULL DEFAULT 'active',
        position   integer     NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT categories_pkey PRIMARY KEY (id),
        CONSTRAINT categories_parent_fkey FOREIGN KEY (parent_id)
          REFERENCES categories (id) ON DELETE RESTRICT,
        CONSTRAINT categories_kind_check CHECK (kind IN (${list(CATEGORY_KINDS)})),
        CONSTRAINT categories_status_check CHECK (status IN (${list(TAXONOMY_STATUSES)})),
        CONSTRAINT categories_slug_check CHECK (slug ~ '${SLUG_PATTERN}'),
        CONSTRAINT categories_position_check CHECK (position >= 0)
      )
    `);

    // Property 3. Scoped by kind so `business/food` and `product/food` can
    // coexist as roots — they are different URL spaces.
    await queryRunner.query(`
      CREATE UNIQUE INDEX categories_parent_slug_key
        ON categories (kind, parent_id, slug) NULLS NOT DISTINCT
    `);

    await queryRunner.query(`CREATE INDEX categories_parent_idx ON categories (parent_id)`);
    await queryRunner.query(`CREATE INDEX categories_kind_status_idx ON categories (kind, status)`);

    // Properties 1 and 2, in one trigger because both read the parent chain and
    // running them separately would walk it twice.
    await queryRunner.query(`
      CREATE FUNCTION categories_hierarchy_check() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        parent_kind text;
        ancestor    uuid;
        hops        integer := 0;
      BEGIN
        IF NEW.parent_id IS NULL THEN
          RETURN NEW;
        END IF;

        IF NEW.parent_id = NEW.id THEN
          RAISE EXCEPTION 'A category cannot be its own parent'
            USING ERRCODE = 'check_violation';
        END IF;

        SELECT kind INTO parent_kind FROM categories WHERE id = NEW.parent_id;

        -- Property 1.
        IF parent_kind IS DISTINCT FROM NEW.kind THEN
          RAISE EXCEPTION 'A % category may not be the parent of a % category', parent_kind, NEW.kind
            USING ERRCODE = 'check_violation';
        END IF;

        -- Property 2. Bounded as well as terminating: a hierarchy deeper than
        -- this is a mistake rather than a taxonomy, and the bound is what stops
        -- a corrupted chain from spinning here forever.
        ancestor := NEW.parent_id;
        WHILE ancestor IS NOT NULL LOOP
          IF ancestor = NEW.id THEN
            RAISE EXCEPTION 'A category cannot be its own ancestor'
              USING ERRCODE = 'check_violation';
          END IF;

          hops := hops + 1;
          IF hops > 20 THEN
            RAISE EXCEPTION 'The category hierarchy is deeper than 20 levels'
              USING ERRCODE = 'check_violation';
          END IF;

          SELECT parent_id INTO ancestor FROM categories WHERE id = ancestor;
        END LOOP;

        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE TRIGGER categories_hierarchy
        BEFORE INSERT OR UPDATE OF parent_id, kind ON categories
        FOR EACH ROW EXECUTE FUNCTION categories_hierarchy_check()
    `);

    /* ---------------------------------------------------------------- topics */

    await queryRunner.query(`
      CREATE TABLE topics (
        id             uuid        NOT NULL DEFAULT gen_random_uuid(),
        name           text        NOT NULL,
        slug           text        NOT NULL,
        description    text,
        status         text        NOT NULL DEFAULT 'active',
        merged_into_id uuid,
        updated_by     uuid,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT topics_pkey PRIMARY KEY (id),
        -- RESTRICT, not CASCADE: deleting a topic that absorbed another would
        -- break exactly the reference the merge existed to preserve.
        CONSTRAINT topics_merged_into_fkey FOREIGN KEY (merged_into_id)
          REFERENCES topics (id) ON DELETE RESTRICT,
        CONSTRAINT topics_slug_key UNIQUE (slug),
        CONSTRAINT topics_status_check CHECK (status IN (${list(TOPIC_STATUSES)})),
        CONSTRAINT topics_slug_check CHECK (slug ~ '${SLUG_PATTERN}'),
        -- Property 4, written as an equivalence so neither half can be relaxed
        -- without the other being read.
        CONSTRAINT topics_merged_check CHECK ((status = 'merged') = (merged_into_id IS NOT NULL)),
        CONSTRAINT topics_self_merge_check CHECK (merged_into_id IS DISTINCT FROM id)
      )
    `);

    await queryRunner.query(`CREATE INDEX topics_status_idx ON topics (status)`);

    /*
     * The reference a merge has to preserve.
     *
     * `entity_id` carries **no foreign key**: it points at `events` (P43) or
     * `groups` (P42) depending on `entity_type`, and a polymorphic reference is
     * not something a database can constrain — the `service_areas.owner_id`
     * precedent. The owning module deletes its own assignments.
     */
    await queryRunner.query(`
      CREATE TABLE topic_assignments (
        topic_id    uuid        NOT NULL,
        entity_type text        NOT NULL,
        entity_id   uuid        NOT NULL,
        position    integer     NOT NULL DEFAULT 0,
        created_at  timestamptz NOT NULL DEFAULT now(),
        -- Property 5: what makes a merge's de-duplication a defined outcome.
        CONSTRAINT topic_assignments_pkey PRIMARY KEY (topic_id, entity_type, entity_id),
        CONSTRAINT topic_assignments_topic_fkey FOREIGN KEY (topic_id)
          REFERENCES topics (id) ON DELETE CASCADE,
        CONSTRAINT topic_assignments_entity_type_check
          CHECK (entity_type IN (${list(TOPIC_ENTITY_TYPES)}))
      )
    `);

    // "Which topics does this event carry?" — the limit check's query, and the
    // one a merge re-points along.
    await queryRunner.query(`
      CREATE INDEX topic_assignments_entity_idx ON topic_assignments (entity_type, entity_id)
    `);
    // "What is trending?" — a window over `created_at` per topic.
    await queryRunner.query(`
      CREATE INDEX topic_assignments_created_idx ON topic_assignments (created_at)
    `);

    /* ------------------------------------------------------------ attributes */

    await queryRunner.query(`
      CREATE TABLE attribute_groups (
        id          uuid        NOT NULL DEFAULT gen_random_uuid(),
        key         text        NOT NULL,
        label       text        NOT NULL,
        description text,
        position    integer     NOT NULL DEFAULT 0,
        status      text        NOT NULL DEFAULT 'active',
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT attribute_groups_pkey PRIMARY KEY (id),
        CONSTRAINT attribute_groups_key_key UNIQUE (key),
        CONSTRAINT attribute_groups_key_check CHECK (key ~ '${KEY_PATTERN}'),
        CONSTRAINT attribute_groups_status_check CHECK (status IN (${list(TAXONOMY_STATUSES)}))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE attributes (
        id                  uuid        NOT NULL DEFAULT gen_random_uuid(),
        group_id            uuid        NOT NULL,
        key                 text        NOT NULL,
        label               text        NOT NULL,
        type                text        NOT NULL,
        filter_mapping_json jsonb,
        position            integer     NOT NULL DEFAULT 0,
        status              text        NOT NULL DEFAULT 'active',
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT attributes_pkey PRIMARY KEY (id),
        CONSTRAINT attributes_group_fkey FOREIGN KEY (group_id)
          REFERENCES attribute_groups (id) ON DELETE CASCADE,
        -- Unique platform-wide, not per group: filter_mapping_json.field and
        -- every business's stored answer are keyed by it, and two groups owning
        -- "wifi" would make "which wifi?" a question the indexer cannot answer.
        CONSTRAINT attributes_key_key UNIQUE (key),
        CONSTRAINT attributes_key_check CHECK (key ~ '${KEY_PATTERN}'),
        CONSTRAINT attributes_type_check CHECK (type IN (${list(ATTRIBUTE_TYPES)})),
        CONSTRAINT attributes_status_check CHECK (status IN (${list(TAXONOMY_STATUSES)}))
      )
    `);

    await queryRunner.query(`CREATE INDEX attributes_group_idx ON attributes (group_id)`);

    await queryRunner.query(`
      CREATE TABLE attribute_options (
        id           uuid        NOT NULL DEFAULT gen_random_uuid(),
        attribute_id uuid        NOT NULL,
        key          text        NOT NULL,
        label        text        NOT NULL,
        position     integer     NOT NULL DEFAULT 0,
        status       text        NOT NULL DEFAULT 'active',
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT attribute_options_pkey PRIMARY KEY (id),
        CONSTRAINT attribute_options_attribute_fkey FOREIGN KEY (attribute_id)
          REFERENCES attributes (id) ON DELETE CASCADE,
        -- Per attribute, unlike the attribute key itself: an option is only ever
        -- read in the context of its attribute.
        CONSTRAINT attribute_options_key_key UNIQUE (attribute_id, key),
        CONSTRAINT attribute_options_key_check CHECK (key ~ '${KEY_PATTERN}'),
        CONSTRAINT attribute_options_status_check CHECK (status IN (${list(TAXONOMY_STATUSES)}))
      )
    `);

    /*
     * Which families apply to which category — the `categories → attribute_groups`
     * edge of `TAX-3`'s chain. A join table rather than a column on either side,
     * because it is many-to-many: *Parking* applies to restaurants and to
     * hotels, and a restaurant has amenities as well as parking.
     */
    await queryRunner.query(`
      CREATE TABLE category_attribute_groups (
        category_id uuid        NOT NULL,
        group_id    uuid        NOT NULL,
        position    integer     NOT NULL DEFAULT 0,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT category_attribute_groups_pkey PRIMARY KEY (category_id, group_id),
        CONSTRAINT category_attribute_groups_category_fkey FOREIGN KEY (category_id)
          REFERENCES categories (id) ON DELETE CASCADE,
        CONSTRAINT category_attribute_groups_group_fkey FOREIGN KEY (group_id)
          REFERENCES attribute_groups (id) ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX category_attribute_groups_group_idx ON category_attribute_groups (group_id)
    `);

    /* -------------------------------------------- category feature eligibility */

    /*
     * `TAX-4`, and PDD §6 step 3's second example. The shape is
     * `geo_feature_rules`' — one answer per capability per node, cascading from
     * the thing it is about — with the dimension changed from a place to a
     * category.
     *
     * It ships empty, which is what makes this whole migration a no-op for
     * `can()`: with no rows, `evaluateCategoryEligibility` returns eligible for
     * every key without looking at a category at all.
     */
    await queryRunner.query(`
      CREATE TABLE category_feature_eligibility (
        id          uuid        NOT NULL DEFAULT gen_random_uuid(),
        category_id uuid        NOT NULL,
        feature_key text        NOT NULL,
        enabled     boolean     NOT NULL,
        note        text,
        updated_by  uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT category_feature_eligibility_pkey PRIMARY KEY (id),
        CONSTRAINT category_feature_eligibility_category_fkey FOREIGN KEY (category_id)
          REFERENCES categories (id) ON DELETE CASCADE,
        CONSTRAINT category_feature_eligibility_unique UNIQUE (category_id, feature_key)
      )
    `);

    // Every evaluation loads the whole table for one key, so this is the index
    // the `can()` step actually uses.
    await queryRunner.query(`
      CREATE INDEX category_feature_eligibility_feature_key_idx
        ON category_feature_eligibility (feature_key)
    `);

    /* --------------------------------------------------------- catalog items */

    await queryRunner.query(`
      CREATE TABLE catalog_items (
        id            uuid        NOT NULL DEFAULT gen_random_uuid(),
        catalog       text        NOT NULL,
        key           text        NOT NULL,
        locale        text        NOT NULL,
        label         text        NOT NULL,
        description   text,
        position      integer     NOT NULL DEFAULT 0,
        status        text        NOT NULL DEFAULT 'active',
        metadata_json jsonb       NOT NULL DEFAULT '{}'::jsonb,
        updated_by    uuid,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT catalog_items_pkey PRIMARY KEY (id),
        -- One row per key per locale: the translation is a row, not a column,
        -- so adding a language never alters the table.
        CONSTRAINT catalog_items_key_key UNIQUE (catalog, key, locale),
        CONSTRAINT catalog_items_catalog_check CHECK (catalog IN (${list(CONTENT_CATALOGS)})),
        CONSTRAINT catalog_items_key_check CHECK (key ~ '${KEY_PATTERN}'),
        CONSTRAINT catalog_items_status_check CHECK (status IN (${list(TAXONOMY_STATUSES)}))
      )
    `);

    // "Give me this catalogue in this locale, in order" — every read there is.
    await queryRunner.query(`
      CREATE INDEX catalog_items_catalog_locale_idx
        ON catalog_items (catalog, locale, status, position)
    `);

    /* -------------------------------------------------------- profile fields */

    /*
     * `PROF-3`, PDD §5.2. It belongs to `modules/profile` rather than
     * `modules/taxonomy` — PDD §4 gives the profile row "field catalog" in
     * words — and lives in this migration because P18's
     * `profile_field_values` is what will reference it, and a foreign key
     * cannot precede its target.
     */
    await queryRunner.query(`
      CREATE TABLE profile_fields (
        id                 uuid        NOT NULL DEFAULT gen_random_uuid(),
        key                text        NOT NULL,
        type               text        NOT NULL,
        label              text        NOT NULL,
        section            text        NOT NULL,
        required           boolean     NOT NULL DEFAULT false,
        filterable         boolean     NOT NULL DEFAULT false,
        premium            boolean     NOT NULL DEFAULT false,
        rec_signal         boolean     NOT NULL DEFAULT false,
        visibility_default text        NOT NULL DEFAULT 'public',
        max_selections     integer,
        unit               text,
        options_json       jsonb       NOT NULL DEFAULT '{"source":"none"}'::jsonb,
        region_rules_json  jsonb       NOT NULL
          DEFAULT '{"hiddenIn":[],"visibleOnlyIn":[],"requiredIn":[]}'::jsonb,
        position           integer     NOT NULL DEFAULT 0,
        status             text        NOT NULL DEFAULT 'active',
        updated_by         uuid,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT profile_fields_pkey PRIMARY KEY (id),
        CONSTRAINT profile_fields_key_key UNIQUE (key),
        CONSTRAINT profile_fields_key_check CHECK (key ~ '${KEY_PATTERN}'),
        CONSTRAINT profile_fields_type_check CHECK (type IN (${list(PROFILE_FIELD_TYPES)})),
        CONSTRAINT profile_fields_visibility_check
          CHECK (visibility_default IN (${list(PROFILE_FIELD_VISIBILITIES)})),
        CONSTRAINT profile_fields_status_check CHECK (status IN (${list(TAXONOMY_STATUSES)})),
        CONSTRAINT profile_fields_max_selections_check
          CHECK (max_selections IS NULL OR max_selections > 0)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX profile_fields_status_position_idx ON profile_fields (status, position)`,
    );
    // "Which fields can be filtered on?" — P65's candidate query builds from it.
    await queryRunner.query(
      `CREATE INDEX profile_fields_filterable_idx ON profile_fields (filterable) WHERE filterable`,
    );

    /*
     * The two seeds a requirement enumerates. Both are `DO NOTHING`, and both
     * are also applied by `pnpm db:seed`, so a catalogue entry added after this
     * migration reaches an existing database without a migration of its own —
     * the arrangement `insertConfigDefaults` and `insertFlagDefaults` have.
     */
    await insertAttributeGroupDefaults(queryRunner);
    await insertProfileFieldDefaults(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Children before parents; the function outlives its trigger and has to be
    // named.
    await queryRunner.query(`DROP TABLE profile_fields`);
    await queryRunner.query(`DROP TABLE catalog_items`);
    await queryRunner.query(`DROP TABLE category_feature_eligibility`);
    await queryRunner.query(`DROP TABLE category_attribute_groups`);
    await queryRunner.query(`DROP TABLE attribute_options`);
    await queryRunner.query(`DROP TABLE attributes`);
    await queryRunner.query(`DROP TABLE attribute_groups`);
    await queryRunner.query(`DROP TABLE topic_assignments`);
    await queryRunner.query(`DROP TABLE topics`);
    await queryRunner.query(`DROP TABLE categories`);
    await queryRunner.query(`DROP FUNCTION categories_hierarchy_check()`);
  }
}
