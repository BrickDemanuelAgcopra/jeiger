/**
 * The only code that reads or writes `ai_prompts`.
 *
 * Two reads matter and they are different questions: **what runs now** (one
 * indexed lookup on the partial unique index, on the hot path of every AI call)
 * and **what has ever run** (the console's version history). Everything else is
 * the console's write path.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type EntityManager } from 'typeorm';
import {
  AiGuardrailsSchema,
  DEFAULT_GUARDRAILS,
  type AiGuardrails,
  type AiPrompt,
  type AiPromptInput,
} from '@jeiger/contracts';

import { AiPromptRow } from '../entities/ai.entity.js';

@Injectable()
export class PromptStore {
  constructor(@InjectRepository(AiPromptRow) private readonly rows: Repository<AiPromptRow>) {}

  /** What runs now, for one key. The hot path. */
  findActive(key: string): Promise<AiPromptRow | null> {
    return this.rows.findOne({ where: { key, active: true } });
  }

  /** Every active prompt — the console's list and the usage dashboard's join. */
  listActive(): Promise<AiPromptRow[]> {
    return this.rows.find({ where: { active: true }, order: { key: 'ASC' } });
  }

  /** Every version of one key, newest first. */
  history(key: string): Promise<AiPromptRow[]> {
    return this.rows.find({ where: { key }, order: { version: 'DESC' } });
  }

  findById(id: string): Promise<AiPromptRow | null> {
    return this.rows.findOne({ where: { id } });
  }

  /** Every key that has any version at all, for the console's index. */
  async keys(): Promise<string[]> {
    const rows = (await this.rows
      .createQueryBuilder('p')
      .select('DISTINCT p.key', 'key')
      .orderBy('p.key', 'ASC')
      .getRawMany()) as { key: string }[];
    return rows.map((row) => row.key);
  }

  /**
   * Write a new version of a key.
   *
   * The version number is assigned **inside the caller's transaction**, behind
   * an advisory lock on the key: two administrators editing the same prompt
   * would otherwise both read `max(version) = 3` and both try to write 4, and
   * one would lose to `ai_prompts_key_version_unique` with a 500 rather than
   * getting version 5.
   *
   * **An advisory lock rather than `SELECT … FOR UPDATE`**, because PostgreSQL
   * refuses `FOR UPDATE` on an aggregate — and a row lock would be the wrong
   * shape anyway: the *first* version of a key has no rows to lock, which is
   * exactly the case two administrators creating the same new prompt would hit.
   * `pg_advisory_xact_lock` locks the key itself and is released at commit,
   * with no row to exist first and nothing to unlock by hand.
   *
   * `activate` is a separate call rather than a flag here, because turning a
   * version on has to turn the previous one off in the same statement pair —
   * see {@link activate}.
   */
  async createVersion(
    manager: EntityManager,
    key: string,
    input: AiPromptInput,
    actorId: string | null,
  ): Promise<AiPromptRow> {
    const repository = manager.getRepository(AiPromptRow);

    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ai_prompt:${key}`]);

    const highest = (await repository
      .createQueryBuilder('p')
      .select('COALESCE(MAX(p.version), 0)', 'max')
      .where('p.key = :key', { key })
      .getRawOne()) as { max: string } | undefined;

    const version = Number.parseInt(highest?.max ?? '0', 10) + 1;

    return repository.save(
      repository.create({
        key,
        version,
        description: input.description ?? null,
        capability: input.capability,
        template: input.template,
        model: input.model ?? null,
        params: input.params,
        guardrailsJson: input.guardrails,
        featureKey: input.featureKey ?? null,
        planRequired: input.planRequired ?? null,
        dailyLimit: input.dailyLimit ?? null,
        tokenLimit: input.tokenLimit ?? null,
        active: false,
        updatedBy: actorId,
      }),
    );
  }

  /**
   * Make one version the active one for its key.
   *
   * Deactivate first, then activate — the only order that works, because
   * `ai_prompts_one_active_per_key` is a unique index and setting the new row
   * active before clearing the old one violates it. The same shape
   * `BillingStore.setDefaultMethod` needed for `payment_methods_one_default`.
   *
   * The manager is the caller's, so the two updates and the caller's audit row
   * are one transaction — a prompt that went live with no record of who made it
   * live is the one outcome this table's history exists to prevent.
   */
  async activate(
    manager: EntityManager,
    id: string,
    actorId: string | null,
  ): Promise<AiPromptRow | null> {
    const repository = manager.getRepository(AiPromptRow);
    const target = await repository.findOne({ where: { id } });
    if (target === null) return null;

    await repository.update({ key: target.key, active: true }, { active: false });
    await repository.update({ id }, { active: true, updatedBy: actorId });
    return repository.findOne({ where: { id } });
  }

  /** Turn a key off entirely: no version active, so every call refuses. */
  async deactivateKey(
    manager: EntityManager,
    key: string,
    actorId: string | null,
  ): Promise<number> {
    const result = await manager
      .getRepository(AiPromptRow)
      .update({ key, active: true }, { active: false, updatedBy: actorId });
    return result.affected ?? 0;
  }
}

/**
 * The row as `@jeiger/contracts` states it.
 *
 * `guardrailsJson` is **parsed rather than cast**: it is a `jsonb` column an
 * administrator wrote, and a row written before a guardrail field existed would
 * otherwise arrive with that field `undefined` and be read as "off" by
 * accident. Parsing applies the schema's defaults, so an old row means exactly
 * what a new one with nothing set means.
 */
export function toAiPrompt(row: AiPromptRow): AiPrompt {
  return {
    id: row.id,
    key: row.key,
    version: row.version,
    description: row.description,
    capability: row.capability,
    template: row.template,
    model: row.model,
    params: {
      stopSequences: [],
      ...row.params,
    },
    guardrails: guardrailsOf(row),
    featureKey: row.featureKey,
    planRequired: row.planRequired,
    dailyLimit: row.dailyLimit,
    tokenLimit: row.tokenLimit,
    active: row.active,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt.toISOString(),
  };
}

/** A row's guardrails, with every unset field at its documented default. */
export function guardrailsOf(row: Pick<AiPromptRow, 'guardrailsJson'>): AiGuardrails {
  const parsed = AiGuardrailsSchema.safeParse(row.guardrailsJson ?? {});
  return parsed.success ? parsed.data : DEFAULT_GUARDRAILS;
}
