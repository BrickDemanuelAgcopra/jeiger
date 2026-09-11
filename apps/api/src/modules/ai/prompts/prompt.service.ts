/**
 * The prompt console's write path (`AI-1`, feature map §33 "Prompts").
 *
 * **Three operations and no fourth: write a version, activate one, turn a key
 * off.** There is deliberately no update — a version is never rewritten, for
 * the reason `fee_schedule` rows and Stripe prices are never rewritten: a
 * summary produced last March was produced by a specific template against a
 * specific model, and editing that row in place erases the only record of what
 * produced it. An edit is a new version, and the old one stays readable.
 *
 * **Every mutation audits inside its own transaction.** CLAUDE.md's rule, and
 * a prompt is exactly the kind of content it exists for: a prompt decides what
 * a model is asked on behalf of the platform, and "who changed this and when"
 * is the first question after a model starts saying something it should not.
 *
 * **A feature key is validated against the catalogue.** The column is `text`
 * rather than a CHECK, because `FEATURE_KEYS` is ninety rows and a deploy that
 * adds one must not need a migration — so the validation is
 * `AiPromptInputSchema`'s, whose `featureKey` is the catalogue's own enum. A
 * prompt naming an uncatalogued key is refused rather than becoming a prompt
 * that `can()` can never allow.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  AiPromptInputSchema,
  AiPromptKeySchema,
  MissingPromptVariableError,
  promptVariables,
  renderPromptTemplate,
  scrubPii,
  type AiPrompt,
  type PiiRedactionCounts,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { estimateTokens } from '../guardrails/guardrails.service.js';
import { guardrailsOf, PromptStore, toAiPrompt } from './prompt.store.js';

export const PROMPT_AUDIT_ENTITY_TYPE = 'ai_prompt';
export const PROMPT_AUDIT_ACTIONS = {
  create: 'ai_prompt.version.create',
  activate: 'ai_prompt.activate',
  deactivate: 'ai_prompt.deactivate',
} as const;

export class PromptRejectedError extends Error {
  constructor(
    readonly reason:
      | 'invalid'
      | 'not_found'
      | 'bad_key'
      | 'missing_variable',
    message: string,
    readonly issues: readonly { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'PromptRejectedError';
  }
}

/** A prompt, plus what the console needs to show beside it. */
export interface PromptWithMeta {
  readonly prompt: AiPrompt;
  /** The `{{var}}` names the template references — the console renders a form from these. */
  readonly variables: readonly string[];
  /** The conservative token estimate, so the console can warn before a save. */
  readonly estimatedTokens: number;
}

@Injectable()
export class PromptService {
  constructor(
    private readonly store: PromptStore,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly config: ConfigStore,
  ) {}

  /** Every key that has any version at all. */
  keys(): Promise<string[]> {
    return this.store.keys();
  }

  /** Every version of one key, newest first. */
  async history(key: string): Promise<readonly PromptWithMeta[]> {
    return (await this.store.history(key)).map((row) => withMeta(row));
  }

  /** Every active prompt — what would run right now. */
  async active(): Promise<readonly PromptWithMeta[]> {
    return (await this.store.listActive()).map((row) => withMeta(row));
  }

  /**
   * Render the active version of a key without running it.
   *
   * The console's "what would actually be sent" button, and the reason it
   * exists is that the three things that make a prompt fail at run time —
   * a missing variable, a PII rule that eats half the template, a template
   * past the input ceiling — are all invisible in the editor. It applies the
   * **same** scrubber and the **same** estimator the run path uses, so a
   * preview that looks fine and a call that refuses cannot disagree.
   *
   * It reports `withinLimit` rather than throwing on a long prompt, because an
   * administrator asking "how long is this" is entitled to the number.
   */
  async preview(
    key: string,
    variables: Readonly<Record<string, string>>,
  ): Promise<{
    text: string;
    redactions: PiiRedactionCounts;
    estimatedTokens: number;
    maxInputTokens: number;
    withinLimit: boolean;
  }> {
    const row = await this.store.findActive(key);
    if (row === null) {
      throw new PromptRejectedError('not_found', `No version of "${key}" is active.`);
    }

    let rendered: string;
    try {
      rendered = renderPromptTemplate(row.template, variables);
    } catch (error) {
      if (error instanceof MissingPromptVariableError) {
        throw new PromptRejectedError('missing_variable', error.message);
      }
      throw error;
    }

    const guardrails = guardrailsOf(row);
    const scrubbed =
      guardrails.scrubPii.length === 0
        ? { text: rendered, redactions: {} as PiiRedactionCounts }
        : scrubPii(rendered, { kinds: guardrails.scrubPii });

    const configuredMax = await this.config.get('ai.max_input_tokens');
    // `Math.min`, exactly as the run path resolves it: a prompt may lower the
    // configured ceiling and never raise it.
    const maxInputTokens = Math.min(row.tokenLimit ?? configuredMax, configuredMax);
    const estimatedTokens = estimateTokens(scrubbed.text);

    return {
      text: scrubbed.text,
      redactions: scrubbed.redactions,
      estimatedTokens,
      maxInputTokens,
      withinLimit: estimatedTokens <= maxInputTokens,
    };
  }

  /**
   * Write a new version of a key.
   *
   * It is **not** activated. Two steps rather than one, because a prompt is
   * content: an administrator writes a draft, reads it back, and then decides
   * to make it live — and a create that activated would make every typo a
   * production change.
   */
  async createVersion(key: string, input: unknown, actorId: string | null): Promise<AiPrompt> {
    const parsedKey = AiPromptKeySchema.safeParse(key);
    if (!parsedKey.success) {
      throw new PromptRejectedError(
        'bad_key',
        'A prompt key is dotted lower_snake_case, 3 to 120 characters.',
      );
    }

    const parsed = AiPromptInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new PromptRejectedError(
        'invalid',
        'That is not a prompt this platform can register.',
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
    }

    return this.dataSource.transaction(async (manager) => {
      const created = await this.store.createVersion(manager, parsedKey.data, parsed.data, actorId);

      await this.audit.record(
        {
          actorId,
          action: PROMPT_AUDIT_ACTIONS.create,
          entityType: PROMPT_AUDIT_ENTITY_TYPE,
          entityId: created.id,
          // No `before`: a version is never rewritten, so there is nothing it
          // replaced. The version it supersedes is found by `version`, which is
          // the column that makes the history readable at all.
          before: null,
          after: {
            key: created.key,
            version: created.version,
            capability: created.capability,
            featureKey: created.featureKey,
            model: created.model,
          },
        },
        manager,
      );

      return toAiPrompt(created);
    });
  }

  /**
   * Make one version live, deactivating whatever was.
   *
   * The store does both in one transaction, because
   * `ai_prompts_one_active_per_key` is a unique index and setting the new row
   * active before clearing the old one violates it.
   */
  async activate(id: string, actorId: string | null): Promise<AiPrompt> {
    return this.dataSource.transaction(async (manager) => {
      const activated = await this.store.activate(manager, id, actorId);
      if (activated === null) {
        throw new PromptRejectedError('not_found', 'There is no such prompt version.');
      }

      await this.audit.record(
        {
          actorId,
          action: PROMPT_AUDIT_ACTIONS.activate,
          entityType: PROMPT_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: { active: false },
          after: { active: true, key: activated.key, version: activated.version },
        },
        manager,
      );

      return toAiPrompt(activated);
    });
  }

  /**
   * Turn a key off entirely.
   *
   * No version active means every `run()` for that key refuses with
   * `unknown_prompt` — which is the per-prompt equivalent of the global kill
   * switch, and the reason an operator does not have to choose between "all AI"
   * and "nothing".
   */
  async deactivate(key: string, actorId: string | null): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const affected = await this.store.deactivateKey(manager, key, actorId);
      if (affected === 0) {
        throw new PromptRejectedError('not_found', 'That key has no active version.');
      }

      await this.audit.record(
        {
          actorId,
          action: PROMPT_AUDIT_ACTIONS.deactivate,
          entityType: PROMPT_AUDIT_ENTITY_TYPE,
          entityId: key,
          before: { active: true },
          after: { active: false },
        },
        manager,
      );
    });
  }
}

/** A row with the two things the console computes rather than stores. */
function withMeta(row: Parameters<typeof toAiPrompt>[0]): PromptWithMeta {
  const prompt = toAiPrompt(row);
  return {
    prompt,
    variables: promptVariables(prompt.template),
    // The same estimate the guardrail enforces with, so a preview cannot show a
    // template as acceptable and then refuse it.
    estimatedTokens: estimateTokens(prompt.template),
  };
}
