/**
 * The Super Admin's ruleset console (`TRN-2`; TASK-244b, PRD §12 q1353, ADR-182 §2).
 *
 * A ruleset is a sport's rules as data: `settings` must parse with the sport's
 * strict schema (`TournamentRulesetSettingsSchema`), a draft is edited freely, a
 * published version is **immutable** (the migration's trigger refuses anything
 * but retiring it), and a change is a **new version** — a new row under the same
 * key, made from any existing version and edited as a draft. A tournament
 * snapshots the settings it was published with, so nothing here changes a
 * tournament already published.
 *
 * Every write is audited in its own transaction (`admin_audit`, the platform rule).
 */

import { Injectable } from '@nestjs/common';
import {
  RULESET_SPORTS,
  TournamentRulesetSettingsSchema,
  type RulesetStatus,
  type TournamentRulesetSettings,
  type TournamentRulesetView,
  type TournamentSport,
} from '@jeiger/contracts';

import { AuditService } from '../config/audit.service.js';
import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentStore, type Db, type RulesetRow } from './tournament.store.js';
import { rulesetView } from './tournament-views.js';

const ENTITY = 'tournament_ruleset';

export interface NewRulesetInput {
  readonly sport: TournamentSport;
  readonly key: string;
  readonly name: string;
  readonly settings: unknown;
}

/** Parse settings for a sport, or refuse naming the first problem's path. */
export function parseRulesetSettings(
  sport: TournamentSport,
  settings: unknown,
): TournamentRulesetSettings {
  if (!RULESET_SPORTS.includes(sport)) {
    throw new TournamentRejectedError(
      'invalid_settings',
      'No ruleset schema exists for this sport yet.',
      {
        sport,
      },
    );
  }
  const parsed = TournamentRulesetSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new TournamentRejectedError('invalid_settings', 'These rules are not valid.', {
      path: issue?.path.join('.') ?? '',
      issue: issue?.message ?? 'invalid',
    });
  }
  if (parsed.data.sport !== sport) {
    throw new TournamentRejectedError('invalid_settings', 'The settings are for another sport.', {
      path: 'sport',
    });
  }
  return parsed.data;
}

@Injectable()
export class TournamentRulesetService {
  constructor(
    private readonly store: TournamentStore,
    private readonly audit: AuditService,
  ) {}

  async list(filter: {
    readonly sport?: TournamentSport;
    readonly status?: RulesetStatus;
  }): Promise<TournamentRulesetView[]> {
    return (await this.store.listRulesets(this.store.pool, filter)).map(rulesetView);
  }

  async get(id: string): Promise<TournamentRulesetView> {
    return rulesetView(await this.load(this.store.pool, id));
  }

  /** A new draft — version 1 of a new key, or the next version of an existing one. */
  async create(input: NewRulesetInput, actorId: string): Promise<TournamentRulesetView> {
    const settings = parseRulesetSettings(input.sport, input.settings);
    return this.store.transaction(async (db) => {
      await this.store.advisoryLock(db, `tournament-ruleset:${input.key}`);
      const existing = await this.store.listRulesets(db, {});
      const sameKey = existing.find((row) => row.key === input.key);
      if (sameKey !== undefined && sameKey.sport !== input.sport) {
        throw new TournamentRejectedError(
          'invalid_settings',
          'This key belongs to another sport.',
          {
            path: 'key',
          },
        );
      }
      const version = await this.store.nextRulesetVersion(db, input.key);
      const row = await this.store.insertRuleset(db, {
        sport: input.sport,
        key: input.key,
        version,
        name: input.name,
        settings,
        createdBy: actorId,
      });
      await this.record(db, actorId, 'tournament.ruleset.create', row, null);
      return rulesetView(row);
    });
  }

  /** Edit a draft's name or settings; a published or retired row is refused (409). */
  async update(
    id: string,
    patch: { readonly name?: string; readonly settings?: unknown },
    actorId: string,
  ): Promise<TournamentRulesetView> {
    return this.store.transaction(async (db) => {
      const before = await this.load(db, id);
      const settings =
        patch.settings === undefined
          ? undefined
          : parseRulesetSettings(before.sport, patch.settings);
      const row = await this.store.updateRulesetDraft(db, id, {
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(settings === undefined ? {} : { settings }),
      });
      if (row === null) throw transition(before.status, 'draft');
      await this.record(db, actorId, 'tournament.ruleset.update', row, before);
      return rulesetView(row);
    });
  }

  async publish(id: string, actorId: string, now = new Date()): Promise<TournamentRulesetView> {
    return this.move(id, 'draft', 'published', 'tournament.ruleset.publish', actorId, now);
  }

  async retire(id: string, actorId: string, now = new Date()): Promise<TournamentRulesetView> {
    return this.move(id, 'published', 'retired', 'tournament.ruleset.retire', actorId, now);
  }

  /** A new draft version copied from any version of a key (`TRN-2`: "a new version is a new row"). */
  async newVersion(id: string, actorId: string): Promise<TournamentRulesetView> {
    return this.store.transaction(async (db) => {
      const source = await this.load(db, id);
      await this.store.advisoryLock(db, `tournament-ruleset:${source.key}`);
      const version = await this.store.nextRulesetVersion(db, source.key);
      const row = await this.store.insertRuleset(db, {
        sport: source.sport,
        key: source.key,
        version,
        name: source.name,
        settings: source.settings,
        createdBy: actorId,
      });
      await this.record(db, actorId, 'tournament.ruleset.version', row, source);
      return rulesetView(row);
    });
  }

  private async move(
    id: string,
    from: RulesetStatus,
    to: RulesetStatus,
    action: string,
    actorId: string,
    now: Date,
  ): Promise<TournamentRulesetView> {
    return this.store.transaction(async (db) => {
      const before = await this.load(db, id);
      if (to === 'published') parseRulesetSettings(before.sport, before.settings);
      const row = await this.store.moveRuleset(db, id, from, to, now);
      if (row === null) throw transition(before.status, from);
      await this.record(db, actorId, action, row, before);
      return rulesetView(row);
    });
  }

  private async load(db: Db, id: string): Promise<RulesetRow> {
    const row = await this.store.rulesetById(db, id);
    if (row === null) throw new TournamentRejectedError('not_found', 'No such ruleset.');
    return row;
  }

  private async record(
    db: Db,
    actorId: string,
    action: string,
    after: RulesetRow,
    before: RulesetRow | null,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: ENTITY,
        entityId: after.id,
        before: before === null ? null : auditShape(before),
        after: auditShape(after),
      },
      this.store.managerOf(db),
    );
  }
}

function auditShape(row: RulesetRow): Record<string, unknown> {
  return {
    key: row.key,
    version: row.version,
    name: row.name,
    status: row.status,
    settings: row.settings,
  };
}

function transition(status: RulesetStatus, expected: RulesetStatus): TournamentRejectedError {
  return new TournamentRejectedError('transition', `Only a ${expected} ruleset can do that.`, {
    status,
  });
}
