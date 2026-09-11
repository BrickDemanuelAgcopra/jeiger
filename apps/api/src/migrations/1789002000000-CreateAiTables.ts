/**
 * The prompt registry and the usage aggregate — `AI-1` (P27 · TASK-027).
 *
 * PDD §5.2 does not abridge either of these into a schema; the P27 prompt gives
 * `ai_prompts` its column list verbatim:
 *
 * ```
 * ai_prompts(key, version, template, model, params, plan_required, daily_limit, token_limit)
 * ```
 *
 * Every one of those is here under that name. Four columns are added beyond
 * them and each answers a question the eight cannot:
 *
 * - **`feature_key`** — the `can()` key that gates the prompt. The P27 prompt
 *   itself requires "per-user/plan quotas via `can()` keys", and a plan id
 *   cannot express that: `plan_required` names *a plan*, and the entitlement
 *   matrix is where "which plan grants which capability" is data. See property
 *   3.
 * - **`capability`** — chat, embed, vision, transcribe or speak. Decides which
 *   provider answers, and a registry that could not say would have to guess
 *   from the template.
 * - **`guardrails_json`** — the P27 prompt names "guardrails (input/output
 *   filters, PII scrubbing, max tokens)" and they have to be per prompt:
 *   scrubbing an address out of "summarise this review" is right and out of
 *   "does this look like a scam" destroys the signal.
 * - **`active`** — which version runs. See property 1.
 *
 * ## Five properties the database establishes
 *
 * 1. **One active version per key, and a version is never rewritten.** A
 *    partial unique index on `(key) WHERE active`, plus `UNIQUE (key, version)`
 *    outright. The `fee_schedule` argument exactly: a summary produced last
 *    March was produced by a specific template against a specific model, and
 *    editing that row in place erases the only record of what produced it. An
 *    edit is a new version; activating it deactivates the old one, and the old
 *    one stays readable.
 *
 * 2. **A version number cannot go backwards into nonsense.** `CHECK (version >= 1)`.
 *    The service assigns the next one for the key inside a transaction that
 *    locks the existing rows, so two administrators editing the same prompt
 *    cannot both write version 4.
 *
 * 3. **`plan_required` is stored and nothing reads it.** It is in the P27
 *    prompt's column list; CLAUDE.md forbids branching on plan names — "Never
 *    branch on plan names or regions in code". Both are true at once only if
 *    this column is a **label**: the console renders "this prompt is for
 *    Premium", and the gate is `feature_key` → `can()` → the entitlement
 *    matrix. `AiService` never selects it. It has no foreign key to `plans` for
 *    the same reason — a constraint would imply an enforcement that does not
 *    exist. PRD §12.
 *
 * 4. **A usage row is per `(day, account, prompt, model)` and its counters only
 *    ever go up.** `CHECK` on each. It is an aggregate written by an upsert
 *    that adds, so two concurrent calls for the same account on the same day
 *    are one row and two increments rather than a read-modify-write that loses
 *    one of them.
 *
 * 5. **`ai_usage_daily.user_id` is nullable, and that is `AUTH-6`.** An
 *    erasure **detaches** rather than deletes: the platform still has to be
 *    able to say what it spent last quarter, and the per-account attribution is
 *    what the person is entitled to have removed. `modules/ai` registers the
 *    contributor; the aggregate survives with a null account, exactly as
 *    `transactions` and `invoices` do (ADR-033 §5). A `NULL` account is also
 *    the legitimate row for a call no account made — a background job in P85.
 *
 * ## What this migration deliberately does not do
 *
 * **It creates no table for the call log.** Feature map §33 asks for
 * "usage/cost/errors/**logs**" and the log is Cassandra's `analytics_events`,
 * which already exists and which `AnalyticsEventsService`'s own header names
 * `ai.completion` as a future producer of. A per-call row in PostgreSQL would
 * be the highest-write table in the platform in the one store PDD §5.1 reserves
 * for transactional truth.
 *
 * **It seeds nothing.** `ai_prompts` ships **empty**: a prompt is copy, and copy
 * is an administrator decision — the same position `notification_templates`
 * takes, and for the same reason. So on a freshly migrated database every
 * `AiService.run` refuses with `unknown_prompt`, which is the reversible
 * direction and is asserted by a test.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { AI_CAPABILITIES } from '@jeiger/contracts';

/** `'a', 'b'` — a CHECK built from the contract's closed list, never retyped. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateAiTables1789002000000 implements MigrationInterface {
  name = 'CreateAiTables1789002000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* ----------------------------------------------------------- ai_prompts */

    await queryRunner.query(`
      CREATE TABLE ai_prompts (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        key             text        NOT NULL,
        version         int         NOT NULL,
        description     text,
        capability      text        NOT NULL,
        template        text        NOT NULL,
        -- NULL resolves through ai.models[capability]. A model id pinned on a
        -- prompt row is a purchasing decision frozen into content.
        model           text,
        params          jsonb       NOT NULL DEFAULT '{}'::jsonb,
        guardrails_json jsonb       NOT NULL DEFAULT '{}'::jsonb,
        -- The enforceable gate. A can() feature key, validated against the
        -- catalogue by the service rather than by a CHECK: FEATURE_KEYS is
        -- ninety rows and a deploy that adds one must not need a migration.
        feature_key     text        NOT NULL,
        -- Property 3. Advisory. No foreign key, because a constraint would
        -- imply an enforcement that does not exist.
        plan_required   uuid,
        daily_limit     int,
        token_limit     int,
        active          boolean     NOT NULL DEFAULT false,
        updated_by      uuid,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ai_prompts_capability_check CHECK (capability IN (${list(AI_CAPABILITIES)})),
        -- Property 2.
        CONSTRAINT ai_prompts_version_check CHECK (version >= 1),
        CONSTRAINT ai_prompts_daily_limit_check CHECK (daily_limit IS NULL OR daily_limit > 0),
        CONSTRAINT ai_prompts_token_limit_check CHECK (token_limit IS NULL OR token_limit > 0),
        CONSTRAINT ai_prompts_key_check CHECK (key ~ '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)*$'),
        -- Property 1, the half that says a version is immutable.
        CONSTRAINT ai_prompts_key_version_unique UNIQUE (key, version)
      )
    `);

    /*
     * Property 1, the half that matters at call time.
     *
     * Partial, so a key's history is unbounded while exactly one row answers
     * "what runs now". `AiService` reads through this index on every call, so
     * it is the hot path as well as the constraint.
     */
    await queryRunner.query(
      `CREATE UNIQUE INDEX ai_prompts_one_active_per_key ON ai_prompts (key) WHERE active`,
    );
    /** The console's list: every version of a key, newest first. */
    await queryRunner.query(
      `CREATE INDEX ai_prompts_key_history_idx ON ai_prompts (key, version DESC)`,
    );

    /* ------------------------------------------------------- ai_usage_daily */

    await queryRunner.query(`
      CREATE TABLE ai_usage_daily (
        -- A surrogate, and nothing looks a row up by it. The real key is the
        -- unique index below, which no PRIMARY KEY can express because
        -- user_id is nullable; this column exists so the row has an identity
        -- at all, which every mapper and every replication tool wants.
        id            uuid        NOT NULL DEFAULT gen_random_uuid(),
        -- A UTC calendar day. Derived by the writer, never by the reader: two
        -- pods in different zones must not write one instant into two rows.
        day           date        NOT NULL,
        -- Property 5. Nullable: an AUTH-6 erasure detaches, and a background
        -- job's call belongs to no account in the first place.
        user_id       uuid,
        prompt_key    text        NOT NULL,
        model         text        NOT NULL,
        calls         int         NOT NULL DEFAULT 0,
        errors        int         NOT NULL DEFAULT 0,
        input_tokens  bigint      NOT NULL DEFAULT 0,
        output_tokens bigint      NOT NULL DEFAULT 0,
        -- Micro-units of currency. Token prices are fractions of a cent, so
        -- minor units cannot represent a single call; and this is a platform
        -- operating cost rather than a movement between a payer and a payee,
        -- which is why it is here and not in transactions (ADR-034).
        cost_micros   bigint      NOT NULL DEFAULT 0,
        currency      char(3)     NOT NULL,
        updated_at    timestamptz NOT NULL DEFAULT now(),
        -- Property 4.
        CONSTRAINT ai_usage_daily_counts_check
          CHECK (calls >= 0 AND errors >= 0 AND input_tokens >= 0
                 AND output_tokens >= 0 AND cost_micros >= 0),
        CONSTRAINT ai_usage_daily_errors_check CHECK (errors <= calls),
        CONSTRAINT ai_usage_daily_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT ai_usage_daily_pkey PRIMARY KEY (id)
      )
    `);

    /*
     * The upsert target.
     *
     * A **unique index** rather than a primary key, because `user_id` is
     * nullable and PostgreSQL treats two NULLs as distinct in a unique
     * constraint — so an anonymous call would insert a new row every time.
     * `COALESCE(user_id, '00000000-…')` in the index expression collapses them
     * onto one row, which is what makes `ON CONFLICT` work for both the
     * attributed and the unattributed case.
     */
    await queryRunner.query(
      `CREATE UNIQUE INDEX ai_usage_daily_key
         ON ai_usage_daily (day, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid), prompt_key, model)`,
    );
    /** The dashboard's window read, and the retention sweep's. */
    await queryRunner.query(`CREATE INDEX ai_usage_daily_day_idx ON ai_usage_daily (day DESC)`);
    /** "What has this account used" — the support console, and the erasure. */
    await queryRunner.query(
      `CREATE INDEX ai_usage_daily_user_idx ON ai_usage_daily (user_id, day DESC)
         WHERE user_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE ai_usage_daily`);
    await queryRunner.query(`DROP TABLE ai_prompts`);
  }
}
