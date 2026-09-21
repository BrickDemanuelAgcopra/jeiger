/**
 * `AI-1` · P84b — a prompt that runs for nobody has no feature key (ADR-097).
 *
 * Its own file beside `1789002000000-CreateAiTables`, rather than a column
 * added to a P84b table's migration, because it changes a constraint on
 * **another module's** table — the rule P67 set when a template-copy migration
 * had to stand alone so a module-only integration suite could apply one table
 * without the other.
 *
 * The change is one direction only: `NOT NULL` becomes nullable, so every
 * existing row is still valid and `down()` is only possible while no row has
 * taken the new state. It says so rather than deleting rows to make room.
 *
 * Why at all: the first two prompts that run in `api-worker` with **no account
 * in the request** arrived with P84b. `AiService.run` asks `can()` with the
 * row's `feature_key`, and `can()` resolves plans against an account — so a
 * key named on such a row would not restrict the feature, it would refuse
 * every call at the `plan` step (PRD §12 q543, and `AiGateKey`'s argument for
 * `embed()` one prompt earlier). Nothing else about the chain changes: the
 * kill switch, the registry, `active` and the row's own `daily_limit` all
 * still run.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AiPromptFeatureKeyOptional1789006600000 implements MigrationInterface {
  name = 'AiPromptFeatureKeyOptional1789006600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE ai_prompts ALTER COLUMN feature_key DROP NOT NULL`);
    await queryRunner.query(
      `COMMENT ON COLUMN ai_prompts.feature_key IS 'The can() key asked before this prompt runs — the enforceable gate. NULL only for a prompt no plan sells and no person triggers (a background job runs with no account, so a key would refuse every call at can()''s plan step rather than gate anything — PRD §12 q543). A null-keyed prompt is still gated by ai.enabled, by active, by its caller''s flag and by daily_limit, which is then one shared bucket.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Refuses rather than deletes: a null-keyed prompt is an administrator's
    // row, and a migration that quietly removed one would take a live feature
    // down on the way back.
    const [blocking] = (await queryRunner.query(
      `SELECT count(*)::int AS rows FROM ai_prompts WHERE feature_key IS NULL`,
    )) as [{ rows: number }];
    if (blocking.rows > 0) {
      throw new Error(
        `${String(blocking.rows)} ai_prompts row(s) have no feature_key; give each one a key ` +
          'or delete it before reverting this migration.',
      );
    }
    await queryRunner.query(`ALTER TABLE ai_prompts ALTER COLUMN feature_key SET NOT NULL`);
  }
}
