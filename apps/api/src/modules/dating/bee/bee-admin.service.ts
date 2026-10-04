/**
 * §40's Dating ▸ Bee/Experiments, the API half (P105b · `DATE-7`; feature map
 * §15's Super Admin column "AI assistant console, questionnaire CMS, cohort
 * manager, geo flag"; ADR-161 §4). The console is TASK-105d's.
 *
 * - **Questionnaire CMS** — Bee's questions, `draft → live → retired`, every
 *   write audited in its own transaction. The rules for an edit are
 *   `beeQuestionUpdateIssues` (contracts): a live question keeps its kind and
 *   every option somebody may have picked.
 * - **Cohort manager** — the invite list and the countries **are**
 *   `bee_pilot`'s `targeting.cohort` and `targeting.countries` (ADR-015,
 *   ADR-160 §2). Nothing is stored here: each write is `FlagsService.update`,
 *   a read-modify-write under the flag's row lock, audited by the flags like
 *   any `/admin/flags` save. The flag's **state** is not changed here — that
 *   is the one decision `/admin/flags` keeps, so a cohort can be prepared
 *   while the pilot is off.
 * - **Assistant console** — read-only: the flag as it stands, the prompt Bee
 *   runs and whether a model can answer, the four rules, and counts.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  BEE_COHORT_MAX,
  beeQuestionTransition,
  beeQuestionUpdateIssues,
  FLAG_DEFAULT_RECORD,
  type AdminBeeCohort,
  type AdminBeeOverview,
  type BeeQuestion,
  type BeeQuestionAction,
  type BeeQuestionInput,
  type BeeQuestionUpdate,
  type FlagRecord,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiEnginePort } from '../../ai/ai.port.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { BeeStore, type BeeQuestionRow } from './bee.store.js';

export const BEE_AUDIT = {
  entity: 'bee_question',
  create: 'dating.bee_question.create',
  update: 'dating.bee_question.update',
  transition: 'dating.bee_question.transition',
  delete: 'dating.bee_question.delete',
} as const;

const BEE_FLAG = 'bee_pilot';

/** What the admin routes refuse with; the controller maps `reason` to a status. */
export class BeeAdminError extends Error {
  constructor(
    readonly reason: 'not_found' | 'conflict' | 'invalid',
    message: string,
  ) {
    super(message);
    this.name = 'BeeAdminError';
  }
}

@Injectable()
export class BeeAdminService {
  constructor(
    private readonly store: BeeStore,
    private readonly audit: AuditService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /* --------------------------------------------------------- questionnaire */

  async questions(): Promise<BeeQuestion[]> {
    return (await this.store.questions()).map(toAdminQuestion);
  }

  async question(key: string): Promise<BeeQuestion> {
    const row = await this.store.question(key);
    if (row === null) throw new BeeAdminError('not_found', 'No such question.');
    return toAdminQuestion(row);
  }

  async createQuestion(input: BeeQuestionInput, actorId: string): Promise<BeeQuestion> {
    const { key, ...fields } = input;
    return this.store.transaction(async (manager) => {
      const row = await this.store.insertQuestion(manager, key, fields, actorId);
      if (row === null) throw new BeeAdminError('conflict', 'A question with that key exists.');
      await this.audit.record(
        {
          actorId,
          action: BEE_AUDIT.create,
          entityType: BEE_AUDIT.entity,
          entityId: key,
          before: null,
          after: toAdminQuestion(row),
        },
        manager,
      );
      return toAdminQuestion(row);
    });
  }

  async updateQuestion(
    key: string,
    update: BeeQuestionUpdate,
    actorId: string,
  ): Promise<BeeQuestion> {
    return this.store.transaction(async (manager) => {
      const before = await this.store.question(key, manager);
      if (before === null) throw new BeeAdminError('not_found', 'No such question.');
      const issues = beeQuestionUpdateIssues(before.state, before, update);
      if (issues.length > 0) throw new BeeAdminError('conflict', issues.join(' '));

      const after = await this.store.updateQuestion(manager, key, update, actorId);
      await this.audit.record(
        {
          actorId,
          action: BEE_AUDIT.update,
          entityType: BEE_AUDIT.entity,
          entityId: key,
          before: toAdminQuestion(before),
          after: toAdminQuestion(after),
        },
        manager,
      );
      return toAdminQuestion(after);
    });
  }

  async transitionQuestion(
    key: string,
    action: BeeQuestionAction,
    actorId: string,
    now = new Date(),
  ): Promise<BeeQuestion> {
    return this.store.transaction(async (manager) => {
      const before = await this.store.question(key, manager);
      if (before === null) throw new BeeAdminError('not_found', 'No such question.');
      const next = beeQuestionTransition(before.state, action);
      if (next === undefined) {
        throw new BeeAdminError('conflict', `A ${before.state} question cannot ${action}.`);
      }
      const after = await this.store.setQuestionState(manager, key, next, actorId, now);
      await this.audit.record(
        {
          actorId,
          action: BEE_AUDIT.transition,
          entityType: BEE_AUDIT.entity,
          entityId: key,
          before: { state: before.state },
          after: { state: after.state, action },
        },
        manager,
      );
      return toAdminQuestion(after);
    });
  }

  /** Delete a draft — the only question nobody can have answered. */
  async deleteQuestion(key: string, actorId: string): Promise<void> {
    await this.store.transaction(async (manager) => {
      const before = await this.store.question(key, manager);
      if (before === null) throw new BeeAdminError('not_found', 'No such question.');
      if (!(await this.store.deleteDraft(manager, key))) {
        throw new BeeAdminError('conflict', 'Only a draft can be deleted; retire a live question.');
      }
      await this.audit.record(
        {
          actorId,
          action: BEE_AUDIT.delete,
          entityType: BEE_AUDIT.entity,
          entityId: key,
          before: toAdminQuestion(before),
          after: null,
        },
        manager,
      );
    });
  }

  /* ---------------------------------------------------------------- cohort */

  async cohort(): Promise<AdminBeeCohort> {
    const record = (await this.flags.rowFor(BEE_FLAG)) ?? FLAG_DEFAULT_RECORD;
    return this.cohortView(record);
  }

  /** Invite people. Already-invited ids are kept once; the list is capped at `BEE_COHORT_MAX`. */
  async invite(userIds: readonly string[], actorId: string): Promise<AdminBeeCohort> {
    const { after } = await this.writeTargeting(actorId, (record) => {
      const cohort = [...new Set([...(record.targeting.cohort ?? []), ...userIds])];
      if (cohort.length > BEE_COHORT_MAX) {
        throw new BeeAdminError(
          'invalid',
          `The pilot’s invite list holds at most ${BEE_COHORT_MAX} people.`,
        );
      }
      return { ...record, targeting: { ...record.targeting, cohort } };
    });
    return this.cohortView(after);
  }

  async uninvite(userId: string, actorId: string): Promise<AdminBeeCohort> {
    const current = (await this.flags.rowFor(BEE_FLAG))?.targeting.cohort ?? [];
    if (!current.includes(userId))
      throw new BeeAdminError('not_found', 'That person is not invited.');
    const { after } = await this.writeTargeting(actorId, (record) => {
      const cohort = (record.targeting.cohort ?? []).filter((id) => id !== userId);
      const { cohort: _dropped, ...rest } = record.targeting;
      return { ...record, targeting: cohort.length === 0 ? rest : { ...rest, cohort } };
    });
    return this.cohortView(after);
  }

  /** The countries the pilot runs in; an empty list removes the restriction. */
  async setCountries(countries: readonly string[], actorId: string): Promise<AdminBeeCohort> {
    const { after } = await this.writeTargeting(actorId, (record) => {
      const { countries: _dropped, ...rest } = record.targeting;
      return {
        ...record,
        targeting: countries.length === 0 ? rest : { ...rest, countries: [...countries] },
      };
    });
    return this.cohortView(after);
  }

  private async writeTargeting(
    actorId: string,
    mutate: (record: FlagRecord) => FlagRecord,
  ): Promise<{ after: FlagRecord }> {
    return this.flags.update(BEE_FLAG, mutate, actorId);
  }

  private async cohortView(record: FlagRecord): Promise<AdminBeeCohort> {
    const members = record.targeting.cohort ?? [];
    const names =
      members.length === 0 ? new Map<string, string>() : await this.names.displayNamesOf(members);
    return {
      state: record.state,
      countries: [...(record.targeting.countries ?? [])],
      members: members.map((userId) => ({ userId, displayName: names.get(userId) ?? null })),
      max: BEE_COHORT_MAX,
    };
  }

  /* ------------------------------------------------------- assistant console */

  async overview(now = new Date()): Promise<AdminBeeOverview> {
    const [flag, promptKey, daily, shortlist, expiry, timeout, questions, answered, proposals, ai] =
      await Promise.all([
        this.flags.rowFor(BEE_FLAG),
        this.config.get('bee.proposal_prompt_key'),
        this.config.get('bee.daily_proposals'),
        this.config.get('bee.shortlist_size'),
        this.config.get('bee.proposal_expiry_hours'),
        this.config.get('bee.ai_timeout_ms'),
        this.store.questionCounts(),
        this.store.answeredCount(),
        this.store.proposalCounts(now),
        this.aiState(),
      ]);
    const record = flag ?? FLAG_DEFAULT_RECORD;
    return {
      flag: {
        key: BEE_FLAG,
        state: record.state,
        cohortSize: record.targeting.cohort?.length ?? 0,
        countries: [...(record.targeting.countries ?? [])],
        editedAt: '/admin/flags (state) · /admin/dating/bee/cohort (invite list, countries)',
      },
      experiment: {
        surface: 'bee_pilot',
        arm: 'bee',
        editedAt: '/admin/experiments',
      },
      ai: { ...ai, promptKey, editedAt: '/admin/ai/prompts' },
      rules: {
        dailyProposals: daily,
        shortlistSize: shortlist,
        proposalExpiryHours: expiry,
        aiTimeoutMs: timeout,
        editedAt: '/admin/config (bee.*)',
      },
      questions,
      answered,
      proposals,
    };
  }

  private async aiState(): Promise<{ enabled: boolean; chatAvailable: boolean }> {
    if (this.ai === null) return { enabled: false, chatAvailable: false };
    try {
      const [enabled, capabilities] = await Promise.all([
        this.ai.isEnabled(),
        this.ai.capabilities(),
      ]);
      return {
        enabled,
        chatAvailable: capabilities.some((entry) => entry.capability === 'chat' && entry.available),
      };
    } catch {
      return { enabled: false, chatAvailable: false };
    }
  }
}

export function toAdminQuestion(row: BeeQuestionRow): BeeQuestion {
  return {
    key: row.key,
    kind: row.kind,
    prompt: { ...row.prompt },
    options: row.options.map((option) => ({ key: option.key, labels: { ...option.labels } })),
    required: row.required,
    position: row.position,
    state: row.state,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    retiredAt: row.retiredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
