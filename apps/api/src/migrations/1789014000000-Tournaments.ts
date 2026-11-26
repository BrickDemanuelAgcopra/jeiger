/**
 * Tournaments — TASK-244b (`TRN-1`–`TRN-4`; PDD §8.14, ADR-182, PRD §12 q1352–q1361).
 *
 * Ten tables in lane `1789014xxxxxx`:
 *
 * - `tournament_rulesets` — a sport's rules as an administrator-edited, versioned
 *   row (`UNIQUE (key, version)`). A draft is edited freely; once published a row
 *   is **frozen by trigger** except for the one move to `retired` and erasure
 *   forgetting its author. Seeded with the USA Pickleball 2026 preset as version 1,
 *   published, so the first sport has rules the day the flag goes on.
 * - `tournaments` — snapshots its ruleset's settings and records the completion
 *   grant at publish (`ruleset_snapshot` and `completion_grant_at` are set together).
 * - `tournament_divisions`, `tournament_entries`, `tournament_entry_members` —
 *   capacity is counted under a per-division advisory lock in the service, never by
 *   a constraint (a sum across rows).
 * - `tournament_stages`, `tournament_matches` — the draw, written once at the lock.
 * - `tournament_results` and `tournament_audit` — **append-only** by trigger; the
 *   one UPDATE allowed is erasure nulling the actor (`AUTH-6`).
 * - `tournament_staff` — director, scorer, check-in, per tournament.
 *
 * Every vocabulary CHECK is the named `col IN (${list(X)})` form so
 * `check-catalogues.test.ts` watches it. No foreign key reaches another module's
 * table (`organizer_user_id`, `group_id`, `venue_business_id`, `event_id` are ids).
 *
 * **Backward-compatible.** New tables only; the release before reads none of them.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ADMISSION_STATES,
  MATCH_OUTCOMES,
  PICKLEBALL_USAP_2026_PRESET,
  RULESET_STATUSES,
  TOURNAMENT_AUDIT_ACTIONS,
  TOURNAMENT_DIVISION_STATUSES,
  TOURNAMENT_ENTRY_KINDS,
  TOURNAMENT_FEE_PAYERS,
  TOURNAMENT_FORMATS,
  TOURNAMENT_MATCH_STATUSES,
  TOURNAMENT_MEMBER_ROLES,
  TOURNAMENT_MEMBER_STATUSES,
  TOURNAMENT_PAYMENT_RAILS,
  TOURNAMENT_PAYMENT_STATES,
  TOURNAMENT_RESULT_KINDS,
  TOURNAMENT_SPORTS,
  TOURNAMENT_STAFF_ROLES,
  TOURNAMENT_STAGE_KINDS,
  TOURNAMENT_STAGE_STATUSES,
  TOURNAMENT_STATUSES,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The seeded preset's identity. */
const USAP_2026_RULESET_KEY = 'pickleball_usap_2026';

/** Append-only, except that erasure may forget who acted (`actor_user_id` → NULL). */
function appendOnly(table: string, columns: readonly string[]): string[] {
  const kept = columns.map((column) => `NEW.${column}`).join(', ');
  const was = columns.map((column) => `OLD.${column}`).join(', ');
  return [
    `CREATE FUNCTION ${table}_append_only() RETURNS trigger AS $$
     BEGIN
       IF TG_OP = 'UPDATE' AND NEW.actor_user_id IS NULL
          AND ROW(${kept}) IS NOT DISTINCT FROM ROW(${was}) THEN
         RETURN NEW;
       END IF;
       RAISE EXCEPTION '${table} is append-only' USING ERRCODE = '0A000';
     END;
     $$ LANGUAGE plpgsql`,
    `CREATE TRIGGER ${table}_no_change BEFORE UPDATE OR DELETE ON ${table}
     FOR EACH ROW EXECUTE FUNCTION ${table}_append_only()`,
  ];
}

export class Tournaments1789014000000 implements MigrationInterface {
  name = 'Tournaments1789014000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE tournament_rulesets (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         sport text NOT NULL,
         key text NOT NULL,
         version int NOT NULL,
         name text NOT NULL,
         settings jsonb NOT NULL,
         status text NOT NULL DEFAULT 'draft',
         created_by uuid,
         published_at timestamptz,
         retired_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_rulesets_sport_check CHECK (sport IN (${list(TOURNAMENT_SPORTS)})),
         CONSTRAINT tournament_rulesets_status_check CHECK (status IN (${list(RULESET_STATUSES)})),
         CONSTRAINT tournament_rulesets_key_format CHECK (key ~ '^[a-z0-9_]{2,64}$'),
         CONSTRAINT tournament_rulesets_version_check CHECK (version >= 1),
         CONSTRAINT tournament_rulesets_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
         CONSTRAINT tournament_rulesets_published_check
           CHECK ((status = 'draft') = (published_at IS NULL)),
         CONSTRAINT tournament_rulesets_retired_check
           CHECK ((status = 'retired') = (retired_at IS NOT NULL)),
         CONSTRAINT tournament_rulesets_key_version_key UNIQUE (key, version)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_rulesets_sport_idx ON tournament_rulesets (sport, status, version)`,
    );
    // A published version never changes (q1353): only `published → retired`, and erasure
    // forgetting the author. A draft is edited and deleted freely.
    await queryRunner.query(
      `CREATE FUNCTION tournament_rulesets_frozen() RETURNS trigger AS $$
       BEGIN
         IF OLD.status = 'draft' AND TG_OP = 'DELETE' THEN
           RETURN OLD;
         END IF;
         IF OLD.status = 'draft' THEN
           RETURN NEW;
         END IF;
         IF TG_OP = 'UPDATE'
            AND ROW(NEW.id, NEW.sport, NEW.key, NEW.version, NEW.name, NEW.settings, NEW.published_at)
              IS NOT DISTINCT FROM
                ROW(OLD.id, OLD.sport, OLD.key, OLD.version, OLD.name, OLD.settings, OLD.published_at)
            AND (NEW.status = OLD.status OR (OLD.status = 'published' AND NEW.status = 'retired'))
            AND (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR NEW.created_by IS NULL) THEN
           RETURN NEW;
         END IF;
         RAISE EXCEPTION 'a published tournament ruleset is immutable' USING ERRCODE = '0A000';
       END;
       $$ LANGUAGE plpgsql`,
    );
    await queryRunner.query(
      `CREATE TRIGGER tournament_rulesets_no_change BEFORE UPDATE OR DELETE ON tournament_rulesets
       FOR EACH ROW EXECUTE FUNCTION tournament_rulesets_frozen()`,
    );
    await queryRunner.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ($1, $2, 1, $3, $4::jsonb, 'published', now())`,
      [
        PICKLEBALL_USAP_2026_PRESET.sport,
        USAP_2026_RULESET_KEY,
        'USA Pickleball 2026',
        JSON.stringify(PICKLEBALL_USAP_2026_PRESET),
      ],
    );

    await queryRunner.query(
      `CREATE TABLE tournaments (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         organizer_user_id uuid,
         group_id uuid,
         sport text NOT NULL,
         title text NOT NULL,
         description text,
         region text NOT NULL,
         currency text NOT NULL,
         timezone text NOT NULL,
         starts_at timestamptz NOT NULL,
         ends_at timestamptz NOT NULL,
         venue_business_id uuid,
         event_id uuid,
         ruleset_id uuid NOT NULL REFERENCES tournament_rulesets (id),
         ruleset_snapshot jsonb,
         status text NOT NULL DEFAULT 'draft',
         completion_grant_at timestamptz,
         fee_payer text NOT NULL DEFAULT 'participant',
         prize_note text,
         version int NOT NULL DEFAULT 0,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournaments_sport_check CHECK (sport IN (${list(TOURNAMENT_SPORTS)})),
         CONSTRAINT tournaments_status_check CHECK (status IN (${list(TOURNAMENT_STATUSES)})),
         CONSTRAINT tournaments_fee_payer_check CHECK (fee_payer IN (${list(TOURNAMENT_FEE_PAYERS)})),
         CONSTRAINT tournaments_title_check CHECK (char_length(title) BETWEEN 1 AND 120),
         CONSTRAINT tournaments_description_check CHECK (char_length(description) <= 4000),
         CONSTRAINT tournaments_region_format CHECK (region ~ '^[A-Z]{2}$'),
         CONSTRAINT tournaments_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
         CONSTRAINT tournaments_window_check CHECK (ends_at >= starts_at),
         CONSTRAINT tournaments_draft_unsnapshotted CHECK (status <> 'draft' OR ruleset_snapshot IS NULL),
         CONSTRAINT tournaments_published_snapshotted
           CHECK (status IN ('draft', 'cancelled') OR ruleset_snapshot IS NOT NULL),
         CONSTRAINT tournaments_grant_with_snapshot
           CHECK ((ruleset_snapshot IS NULL) = (completion_grant_at IS NULL))
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournaments_organizer_idx ON tournaments (organizer_user_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX tournaments_status_idx ON tournaments (status, starts_at)`,
    );

    await queryRunner.query(
      `CREATE TABLE tournament_divisions (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tournament_id uuid NOT NULL REFERENCES tournaments (id) ON DELETE CASCADE,
         name text NOT NULL,
         entry_kind text NOT NULL,
         team_size int NOT NULL,
         format text NOT NULL,
         format_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
         capacity int NOT NULL,
         entry_fee_minor bigint NOT NULL DEFAULT 0,
         eligibility jsonb NOT NULL DEFAULT '{}'::jsonb,
         status text NOT NULL DEFAULT 'active',
         ordinal int NOT NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_divisions_entry_kind_check
           CHECK (entry_kind IN (${list(TOURNAMENT_ENTRY_KINDS)})),
         CONSTRAINT tournament_divisions_format_check CHECK (format IN (${list(TOURNAMENT_FORMATS)})),
         CONSTRAINT tournament_divisions_status_check
           CHECK (status IN (${list(TOURNAMENT_DIVISION_STATUSES)})),
         CONSTRAINT tournament_divisions_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
         CONSTRAINT tournament_divisions_team_size_check CHECK (team_size >= 1),
         CONSTRAINT tournament_divisions_capacity_check CHECK (capacity >= 2),
         CONSTRAINT tournament_divisions_fee_check CHECK (entry_fee_minor >= 0),
         CONSTRAINT tournament_divisions_ordinal_check CHECK (ordinal >= 0),
         CONSTRAINT tournament_divisions_ordinal_key UNIQUE (tournament_id, ordinal)
       )`,
    );

    await queryRunner.query(
      `CREATE TABLE tournament_entries (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         division_id uuid NOT NULL REFERENCES tournament_divisions (id) ON DELETE CASCADE,
         captain_user_id uuid,
         display_name text NOT NULL,
         admission text NOT NULL,
         payment text NOT NULL DEFAULT 'not_required',
         payment_rail text,
         seed int,
         rating_snapshot jsonb,
         offer_expires_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_entries_admission_check CHECK (admission IN (${list(ADMISSION_STATES)})),
         CONSTRAINT tournament_entries_payment_check
           CHECK (payment IN (${list(TOURNAMENT_PAYMENT_STATES)})),
         CONSTRAINT tournament_entries_payment_rail_check
           CHECK (payment_rail IN (${list(TOURNAMENT_PAYMENT_RAILS)})),
         CONSTRAINT tournament_entries_name_check CHECK (char_length(display_name) BETWEEN 1 AND 160),
         CONSTRAINT tournament_entries_seed_check CHECK (seed >= 1),
         CONSTRAINT tournament_entries_offer_check
           CHECK ((admission = 'offered') = (offer_expires_at IS NOT NULL))
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_entries_division_idx ON tournament_entries (division_id, admission, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_entries_captain_idx ON tournament_entries (captain_user_id)`,
    );

    await queryRunner.query(
      `CREATE TABLE tournament_entry_members (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         entry_id uuid NOT NULL REFERENCES tournament_entries (id) ON DELETE CASCADE,
         user_id uuid,
         display_name text NOT NULL,
         role text NOT NULL,
         status text NOT NULL,
         invite_token_hash text,
         invite_expires_at timestamptz,
         responded_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_entry_members_role_check CHECK (role IN (${list(TOURNAMENT_MEMBER_ROLES)})),
         CONSTRAINT tournament_entry_members_status_check
           CHECK (status IN (${list(TOURNAMENT_MEMBER_STATUSES)})),
         CONSTRAINT tournament_entry_members_name_check
           CHECK (char_length(display_name) BETWEEN 1 AND 80),
         CONSTRAINT tournament_entry_members_invite_check
           CHECK (status <> 'invited' OR invite_expires_at IS NOT NULL)
       )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX tournament_entry_members_user_key
         ON tournament_entry_members (entry_id, user_id) WHERE user_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_entry_members_user_idx ON tournament_entry_members (user_id)`,
    );

    await queryRunner.query(
      `CREATE TABLE tournament_stages (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         division_id uuid NOT NULL REFERENCES tournament_divisions (id) ON DELETE CASCADE,
         ordinal int NOT NULL,
         kind text NOT NULL,
         settings jsonb NOT NULL DEFAULT '{}'::jsonb,
         status text NOT NULL DEFAULT 'pending',
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_stages_kind_check CHECK (kind IN (${list(TOURNAMENT_STAGE_KINDS)})),
         CONSTRAINT tournament_stages_status_check
           CHECK (status IN (${list(TOURNAMENT_STAGE_STATUSES)})),
         CONSTRAINT tournament_stages_ordinal_check CHECK (ordinal >= 1),
         CONSTRAINT tournament_stages_ordinal_key UNIQUE (division_id, ordinal)
       )`,
    );

    await queryRunner.query(
      `CREATE TABLE tournament_matches (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         stage_id uuid NOT NULL REFERENCES tournament_stages (id) ON DELETE CASCADE,
         pool int,
         round int NOT NULL,
         slot int NOT NULL,
         entry_a uuid REFERENCES tournament_entries (id),
         entry_b uuid REFERENCES tournament_entries (id),
         source_a jsonb NOT NULL,
         source_b jsonb NOT NULL,
         third_place boolean NOT NULL DEFAULT false,
         status text NOT NULL DEFAULT 'unassigned',
         winner_entry uuid REFERENCES tournament_entries (id),
         court_label text,
         scheduled_at timestamptz,
         version int NOT NULL DEFAULT 0,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_matches_status_check
           CHECK (status IN (${list(TOURNAMENT_MATCH_STATUSES)})),
         CONSTRAINT tournament_matches_round_check CHECK (round >= 1),
         CONSTRAINT tournament_matches_slot_check CHECK (slot >= 0),
         CONSTRAINT tournament_matches_pool_check CHECK (pool >= 0),
         CONSTRAINT tournament_matches_distinct_check CHECK (entry_a IS DISTINCT FROM entry_b OR entry_a IS NULL)
       )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX tournament_matches_position_key
         ON tournament_matches (stage_id, COALESCE(pool, -1), round, slot)`,
    );

    await queryRunner.query(
      `CREATE TABLE tournament_results (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         match_id uuid NOT NULL REFERENCES tournament_matches (id),
         kind text NOT NULL,
         games jsonb NOT NULL DEFAULT '[]'::jsonb,
         outcome text NOT NULL,
         winner_side text,
         reason text,
         actor_user_id uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_results_kind_check CHECK (kind IN (${list(TOURNAMENT_RESULT_KINDS)})),
         CONSTRAINT tournament_results_outcome_check CHECK (outcome IN (${list(MATCH_OUTCOMES)})),
         CONSTRAINT tournament_results_side_check CHECK (winner_side IN ('a', 'b'))
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_results_match_idx ON tournament_results (match_id, created_at)`,
    );
    for (const statement of appendOnly('tournament_results', [
      'id',
      'match_id',
      'kind',
      'games',
      'outcome',
      'winner_side',
      'reason',
      'created_at',
    ])) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await queryRunner.query(statement);
    }

    await queryRunner.query(
      `CREATE TABLE tournament_staff (
         tournament_id uuid NOT NULL REFERENCES tournaments (id) ON DELETE CASCADE,
         user_id uuid NOT NULL,
         role text NOT NULL,
         created_by uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_staff_role_check CHECK (role IN (${list(TOURNAMENT_STAFF_ROLES)})),
         PRIMARY KEY (tournament_id, user_id)
       )`,
    );
    await queryRunner.query(`CREATE INDEX tournament_staff_user_idx ON tournament_staff (user_id)`);

    await queryRunner.query(
      `CREATE TABLE tournament_audit (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tournament_id uuid NOT NULL REFERENCES tournaments (id),
         actor_user_id uuid,
         action text NOT NULL,
         entry_id uuid,
         reason text,
         detail jsonb NOT NULL DEFAULT '{}'::jsonb,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(TOURNAMENT_AUDIT_ACTIONS)})),
         CONSTRAINT tournament_audit_reason_check CHECK (char_length(reason) <= 500)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_audit_tournament_idx ON tournament_audit (tournament_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_audit_actor_idx ON tournament_audit (actor_user_id)`,
    );
    for (const statement of appendOnly('tournament_audit', [
      'id',
      'tournament_id',
      'action',
      'entry_id',
      'reason',
      'detail',
      'created_at',
    ])) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await queryRunner.query(statement);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_audit`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS tournament_audit_append_only()`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_staff`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_results`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS tournament_results_append_only()`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_matches`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_stages`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_entry_members`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_entries`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_divisions`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournaments`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_rulesets`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS tournament_rulesets_frozen()`);
  }
}
