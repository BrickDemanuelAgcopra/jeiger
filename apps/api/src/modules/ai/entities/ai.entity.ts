/**
 * `ai_prompts` and `ai_usage_daily` — `AI-1`.
 *
 * Both tables' reasoning is in the migration's header; what is worth repeating
 * where the code reads them is the two columns that behave unlike their
 * neighbours.
 *
 * **`plan_required` is never selected by `AiService`.** It is in the P27
 * prompt's column list, and CLAUDE.md forbids branching on plan names. Both are
 * true at once only if this is a *label*: the console renders it, and the gate
 * is `feature_key` → `can()` → the entitlement matrix. Anything that reads this
 * column to make a decision is a bug.
 *
 * **`ai_usage_daily.user_id` is nullable and that is `AUTH-6`.** An erasure
 * detaches rather than deletes, because the platform still has to say what it
 * spent last quarter. It is also the legitimate value for a call no account
 * made.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type {
  AiCapability,
  AiGuardrails,
  AiPromptParams,
  CurrencyCode,
  FeatureKey,
} from '@jeiger/contracts';

@Entity({ name: 'ai_prompts' })
@Index('ai_prompts_key_history_idx', ['key', 'version'])
export class AiPromptRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** Dotted lower_snake_case. There is no catalogue — see `AiPromptKeySchema`. */
  @Column({ type: 'text' })
  key!: string;

  /** Monotonic per key. A version is never rewritten; an edit is a new one. */
  @Column({ type: 'int' })
  version!: number;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text' })
  capability!: AiCapability;

  /** `{{var}}` placeholders only. Not Handlebars — see `renderPromptTemplate`. */
  @Column({ type: 'text' })
  template!: string;

  /** Null resolves through `ai.models[capability]`, then `AI_DEFAULT_MODEL`. */
  @Column({ type: 'text', nullable: true })
  model!: string | null;

  @Column({ type: 'jsonb', default: () => `'{}'::jsonb` })
  params!: Partial<AiPromptParams>;

  @Column({ name: 'guardrails_json', type: 'jsonb', default: () => `'{}'::jsonb` })
  guardrailsJson!: Partial<AiGuardrails>;

  /**
   * The `can()` key that gates this prompt, or `null`.
   *
   * Nullable since P84b: a prompt run by `api-worker` for nobody has no plan
   * to resolve against, and a key named anyway would refuse every call at
   * `can()`'s `plan` step rather than gate anything. `AiPromptInputSchema`
   * carries the whole argument.
   */
  @Column({ name: 'feature_key', type: 'text', nullable: true })
  featureKey!: FeatureKey | null;

  /** Advisory. Nothing reads it — see the header. */
  @Column({ name: 'plan_required', type: 'uuid', nullable: true })
  planRequired!: string | null;

  /** Calls per account per day for this prompt, beyond whatever `can()` allowed. */
  @Column({ name: 'daily_limit', type: 'int', nullable: true })
  dailyLimit!: number | null;

  /** Ceiling on estimated *input* tokens; `ai.max_input_tokens` otherwise. */
  @Column({ name: 'token_limit', type: 'int', nullable: true })
  tokenLimit!: number | null;

  /** At most one true per key — a partial unique index, not a convention. */
  @Column({ type: 'boolean', default: false })
  active!: boolean;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * The daily aggregate.
 *
 * **The primary key is a surrogate and nothing looks a row up by it.** The real
 * key — the upsert target — is a unique *index* over
 * `(day, COALESCE(user_id, …), prompt_key, model)`, and it has to be an index
 * rather than a key because `user_id` is nullable and PostgreSQL treats two
 * NULLs as distinct in a unique constraint: an unattributed call would insert a
 * new row every time. A composite `@PrimaryColumn` set would also be a lie in
 * the other direction, because TypeORM forbids a nullable primary column, which
 * is exactly what `user_id` is.
 */
@Entity({ name: 'ai_usage_daily' })
@Index('ai_usage_daily_user_idx', ['userId', 'day'])
export class AiUsageDailyRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ type: 'date' })
  day!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ name: 'prompt_key', type: 'text' })
  promptKey!: string;

  @Column({ type: 'text' })
  model!: string;

  @Column({ type: 'int', default: 0 })
  calls!: number;

  @Column({ type: 'int', default: 0 })
  errors!: number;

  @Column({ name: 'input_tokens', type: 'bigint', default: 0 })
  inputTokens!: string;

  @Column({ name: 'output_tokens', type: 'bigint', default: 0 })
  outputTokens!: string;

  /** Micro-units of `currency`. See ADR-034 for why not minor units. */
  @Column({ name: 'cost_micros', type: 'bigint', default: 0 })
  costMicros!: string;

  @Column({ type: 'char', length: 3 })
  currency!: CurrencyCode;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * A `bigint` column as a number.
 *
 * The same helper `fee_schedule` and `transactions` use, and for the same
 * reason: `node-postgres` hands `int8` back as a string, and a count that
 * arrives as `"250"` and is added to a number is `"0250"`.
 */
export function bigintToNumber(value: string | number | null): number {
  if (value === null) return 0;
  return typeof value === 'number' ? value : Number.parseInt(value, 10);
}
