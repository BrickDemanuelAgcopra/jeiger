/**
 * `locations`, `geo_feature_rules` and `service_areas` — PRD `GEO-1`, `GEO-2`,
 * PDD §4 `geo`, feature map §4.
 *
 * **It creates no extension.** `infra/local/init/postgres/01-extensions.sql`
 * installs PostGIS as the superuser at container init and says why: the four
 * application roles are not superusers, so a migration that tried would fail on
 * every real deployment. What this migration does instead is *check* — because
 * "type geometry does not exist" halfway through a CREATE TABLE is a much worse
 * thing to read at 3am than a sentence naming the extension and the file that
 * installs it.
 *
 * Four properties the database establishes and the application could not:
 *
 * 1. **A parent is always broader than its child.** `GEO-1` writes the six
 *    tiers as an arrow chain, and `canParentLocation` (`@jeiger/contracts`)
 *    reads that as a *rank* comparison so a city can sit directly under a
 *    country — Monaco and Singapore have no state tier. The trigger below is
 *    the same rule in SQL, and it buys a second property for free: since rank
 *    strictly decreases on the way up and is bounded below by zero, **a parent
 *    cycle is impossible**. No recursive check, no `WITH RECURSIVE` guard, no
 *    depth limit.
 *
 * 2. **`(parent_id, slug)` is unique with `NULLS NOT DISTINCT`.** Without the
 *    modifier two root countries could share a slug, because PostgreSQL treats
 *    NULL parents as distinct — and `/geo/locations/france` would then have two
 *    answers. PostgreSQL 15+; the local and cluster images are 16.
 *
 * 3. **`external_ref` is unique where it is present.** It is what makes the
 *    GeoNames import idempotent: re-running it updates the row it created last
 *    time rather than doubling the hierarchy. A partial index, because a
 *    hand-made location has none and a thousand of those must not collide.
 *
 * 4. **A service area is exactly one shape.** A named location, a centre with a
 *    radius, or a boundary — never two, because "which wins" is a question
 *    nobody meant to ask (`ServiceAreaInputSchema` states the same rule for the
 *    caller, and this states it for anything that reaches the table another
 *    way).
 *
 * All three tables ship **empty**. With no `locations` there is nothing to
 * resolve, and with no `geo_feature_rules` every capability is available
 * everywhere — the same "the migration that created it changes nothing" posture
 * `eligibility_rules` takes. The hierarchy arrives through
 * `POST /admin/locations/import` or by hand.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { LOCATION_KINDS, SERVICE_AREA_OWNER_TYPES } from '@jeiger/contracts';

/** `'country', 'state', …` — written from the catalogue so the two cannot drift. */
const KIND_LIST = LOCATION_KINDS.map((kind) => `'${kind}'`).join(', ');
const OWNER_TYPE_LIST = SERVICE_AREA_OWNER_TYPES.map((type) => `'${type}'`).join(', ');

/** The `CASE` arms of `location_kind_rank`, in `LOCATION_KINDS` order. */
const KIND_RANK_ARMS = LOCATION_KINDS.map(
  (kind, index) => `WHEN '${kind}' THEN ${String(index)}`,
).join(' ');

export class CreateGeoHierarchy1789000800000 implements MigrationInterface {
  name = 'CreateGeoHierarchy1789000800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
          RAISE EXCEPTION 'GEO-1 needs the postgis extension. It is installed by the superuser at database init (infra/local/init/postgres/01-extensions.sql); application roles cannot CREATE EXTENSION.'
            USING ERRCODE = 'feature_not_supported';
        END IF;
      END
      $$
    `);

    /*
     * IMMUTABLE so it can be used in an index or a CHECK later without
     * PostgreSQL refusing; it reads nothing but its argument. `NULL` for an
     * uncatalogued kind rather than a raise, so the CHECK constraint stays the
     * one place a bad kind is rejected and this function has exactly one job.
     */
    await queryRunner.query(`
      CREATE FUNCTION location_kind_rank(kind text) RETURNS smallint
      LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
        SELECT (CASE kind ${KIND_RANK_ARMS} END)::smallint
      $$
    `);

    await queryRunner.query(`
      CREATE TABLE locations (
        id            uuid                        NOT NULL DEFAULT gen_random_uuid(),
        kind          text                        NOT NULL,
        parent_id     uuid,
        name          text                        NOT NULL,
        slug          text                        NOT NULL,
        code          text,
        geom          geometry(MultiPolygon, 4326),
        centroid      geometry(Point, 4326),
        timezone      text,
        currency      text,
        language      text,
        featured      boolean                     NOT NULL DEFAULT false,
        supported     boolean                     NOT NULL DEFAULT true,
        override_json jsonb                       NOT NULL DEFAULT '{}'::jsonb,
        external_ref  text,
        population    integer,
        created_at    timestamptz                 NOT NULL DEFAULT now(),
        updated_at    timestamptz                 NOT NULL DEFAULT now(),
        CONSTRAINT locations_pkey PRIMARY KEY (id),
        CONSTRAINT locations_parent_fkey FOREIGN KEY (parent_id)
          REFERENCES locations (id) ON DELETE RESTRICT,
        CONSTRAINT locations_kind_check CHECK (kind IN (${KIND_LIST})),
        -- A country is the only root, and every country is one. Written as an
        -- equivalence rather than two CHECKs so neither half can be relaxed
        -- without the other being read.
        CONSTRAINT locations_root_check CHECK ((parent_id IS NULL) = (kind = 'country')),
        CONSTRAINT locations_slug_check CHECK (slug ~ '^[a-z0-9][a-z0-9-]*$'),
        CONSTRAINT locations_currency_check CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
        CONSTRAINT locations_population_check CHECK (population IS NULL OR population >= 0)
      )
    `);

    // See property 2 in the header.
    await queryRunner.query(`
      CREATE UNIQUE INDEX locations_parent_slug_key
        ON locations (parent_id, slug) NULLS NOT DISTINCT
    `);

    // Property 3 — what makes the import idempotent.
    await queryRunner.query(`
      CREATE UNIQUE INDEX locations_external_ref_key
        ON locations (external_ref) WHERE external_ref IS NOT NULL
    `);

    await queryRunner.query(`CREATE INDEX locations_parent_idx ON locations (parent_id)`);
    await queryRunner.query(`CREATE INDEX locations_kind_idx ON locations (kind)`);

    /*
     * `code` is not unique — GeoNames itself has `CA` as both a country
     * (Canada) and an admin1 (California) — so it is an index rather than a
     * constraint, and it is scoped by kind because every lookup that uses it
     * knows which tier it wants ("the country whose code is DE").
     */
    await queryRunner.query(`CREATE INDEX locations_kind_code_idx ON locations (kind, code)`);

    // Feature map §4's "featured cities": a partial index, because the featured
    // set is a handful of rows out of hundreds of thousands.
    await queryRunner.query(
      `CREATE INDEX locations_featured_idx ON locations (kind) WHERE featured`,
    );

    /*
     * The two spatial indexes, and the reason both exist rather than one:
     * `geom` answers "which location contains this point" (`ST_Covers`) and
     * `centroid` answers "which locations are within this radius"
     * (`ST_DWithin`). A city has a centroid long before anybody uploads its
     * boundary, so the radius query must not depend on `geom` being present.
     */
    await queryRunner.query(`CREATE INDEX locations_geom_gix ON locations USING gist (geom)`);
    await queryRunner.query(
      `CREATE INDEX locations_centroid_gix ON locations USING gist (centroid)`,
    );

    // Property 1.
    await queryRunner.query(`
      CREATE FUNCTION locations_parent_must_be_broader() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        parent_kind text;
      BEGIN
        IF NEW.parent_id IS NULL THEN
          RETURN NEW;
        END IF;

        IF NEW.parent_id = NEW.id THEN
          RAISE EXCEPTION 'A location cannot be its own parent'
            USING ERRCODE = 'check_violation';
        END IF;

        SELECT kind INTO parent_kind FROM locations WHERE id = NEW.parent_id;

        IF location_kind_rank(parent_kind) >= location_kind_rank(NEW.kind) THEN
          RAISE EXCEPTION 'A % may not be the parent of a %', parent_kind, NEW.kind
            USING ERRCODE = 'check_violation';
        END IF;

        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE TRIGGER locations_hierarchy_check
        BEFORE INSERT OR UPDATE OF parent_id, kind ON locations
        FOR EACH ROW EXECUTE FUNCTION locations_parent_must_be_broader()
    `);

    /*
     * PDD §6 step 2, the location half. `eligibility_rules` (P13) is the other
     * half and states countries and ages; these rows name a *node*, so "not in
     * California" and "Manhattan only" are writable without enumerating
     * anything. `UNIQUE (feature_key, location_id)` is what lets a console ask
     * "what is the answer here?" and get one — see the note on
     * `GeoFeatureRuleSchema`.
     *
     * `ON DELETE CASCADE` from `locations`: a rule about a place that no longer
     * exists is not a rule, and leaving one behind would make a re-imported
     * location silently inherit a restriction nobody could see.
     */
    await queryRunner.query(`
      CREATE TABLE geo_feature_rules (
        id          uuid        NOT NULL DEFAULT gen_random_uuid(),
        feature_key text        NOT NULL,
        location_id uuid        NOT NULL,
        allowed     boolean     NOT NULL,
        note        text,
        updated_by  uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT geo_feature_rules_pkey PRIMARY KEY (id),
        CONSTRAINT geo_feature_rules_location_fkey FOREIGN KEY (location_id)
          REFERENCES locations (id) ON DELETE CASCADE,
        CONSTRAINT geo_feature_rules_unique UNIQUE (feature_key, location_id)
      )
    `);

    // Every evaluation loads the whole table for one key, so this is the index
    // the `can()` step actually uses.
    await queryRunner.query(
      `CREATE INDEX geo_feature_rules_feature_key_idx ON geo_feature_rules (feature_key)`,
    );

    /*
     * Feature map §4's "Service areas". `owner_id` carries **no foreign key**:
     * it points at `businesses` (P19), `groups` (P42) or a network (P100)
     * depending on `owner_type`, and a polymorphic reference is not something a
     * database can constrain. The `user_roles.scope_id` precedent, for the same
     * reason and with the same consequence — the owning module deletes its own
     * areas rather than relying on a cascade.
     */
    await queryRunner.query(`
      CREATE TABLE service_areas (
        id          uuid        NOT NULL DEFAULT gen_random_uuid(),
        owner_type  text        NOT NULL,
        owner_id    uuid        NOT NULL,
        label       text,
        location_id uuid,
        center      geometry(Point, 4326),
        radius_m    integer,
        geom        geometry(MultiPolygon, 4326),
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT service_areas_pkey PRIMARY KEY (id),
        CONSTRAINT service_areas_location_fkey FOREIGN KEY (location_id)
          REFERENCES locations (id) ON DELETE RESTRICT,
        CONSTRAINT service_areas_owner_type_check CHECK (owner_type IN (${OWNER_TYPE_LIST})),
        CONSTRAINT service_areas_radius_check CHECK (
          (center IS NULL) = (radius_m IS NULL) AND (radius_m IS NULL OR radius_m > 0)
        ),
        -- Property 4: exactly one shape.
        CONSTRAINT service_areas_shape_check CHECK (
          (location_id IS NOT NULL)::int + (center IS NOT NULL)::int + (geom IS NOT NULL)::int = 1
        )
      )
    `);

    await queryRunner.query(
      `CREATE INDEX service_areas_owner_idx ON service_areas (owner_type, owner_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX service_areas_location_idx ON service_areas (location_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX service_areas_geom_gix ON service_areas USING gist (geom)`,
    );
    await queryRunner.query(
      `CREATE INDEX service_areas_center_gix ON service_areas USING gist (center)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // `service_areas` first: it references `locations`, and `geo_feature_rules`
    // does too. The function outlives its trigger and has to be named.
    await queryRunner.query(`DROP TABLE service_areas`);
    await queryRunner.query(`DROP TABLE geo_feature_rules`);
    await queryRunner.query(`DROP TABLE locations`);
    await queryRunner.query(`DROP FUNCTION locations_parent_must_be_broader()`);
    await queryRunner.query(`DROP FUNCTION location_kind_rank(text)`);
  }
}
