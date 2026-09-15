/* oxlint-disable no-await-in-loop -- the nightly pass scores one organizer at a
   time: each is its own transaction and its own badge decision. */
/**
 * Organizer reputation — the quality score, Super Organizer, Featured Organizer
 * and their revocation (`GRP-4`; feature map §10 "Group quality / organizer
 * reputation", §16 "Super Organizer"; P50 · TASK-050; ADR-058).
 *
 * The algorithm is `scoreOrganizer` and `decideRecognition` in
 * `@jeiger/contracts` — pure, property-tested, and every number a config row.
 * This service gathers the signals, applies the decision, stores the row and
 * sets the badge.
 *
 * ## One organizer's run
 *
 * 1. Signals from `GroupSignalRegistry` over `group.reputation_scoring.windowDays`.
 *    **A source that throws aborts the run** and yesterday's row stands — see
 *    the registry for why an outage must not revoke a badge.
 * 2. Score; lock the row; decide against what it held and whether it is
 *    suppressed; store.
 * 3. After the commit, `EARNED_BADGES.setEarned('super_organizer', …)`. The
 *    badge follows the row; a badge an administrator granted or revoked by hand
 *    is theirs (the port's rule). A failed badge write is logged and the next
 *    run repeats it — the row is the record.
 *
 * ## Revocation (§10's Super Admin "revocation")
 *
 * `suppress` sets `suppressed` with a reason, in a transaction with its
 * `admin_audit` row, and takes the earned badge off. The nightly run then
 * awards nothing to that account until `restore`, which clears it and rescores.
 * The database refuses a suppressed row holding a recognition.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  decideRecognition,
  scoreOrganizer,
  type AdminOrganizerReputation,
  type OrganizerRecognition,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EARNED_BADGES, type EarnedBadgesPort } from '../../profile/badges/earned-badges.port.js';
import { GROUP_AUDIT_ACTIONS, GROUP_ENTITY_TYPES } from '../group.constants.js';
import type { OrganizerReputationRow } from '../entities/group-discussion.entity.js';
import { GroupSignalRegistry } from '../signals/group-signal.registry.js';
import { GroupInsightsStore } from './group-insights.store.js';

const DAY_MS = 86_400_000;
const FEATURED_LIST_MAX = 50;

export class ReputationNotFoundError extends Error {
  constructor(userId: string) {
    super(`No reputation is recorded for ${userId}.`);
    this.name = 'ReputationNotFoundError';
  }
}

@Injectable()
export class OrganizerReputationService {
  private readonly logger = new Logger(OrganizerReputationService.name);

  constructor(
    private readonly insights: GroupInsightsStore,
    private readonly signals: GroupSignalRegistry,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    @Optional() @Inject(EARNED_BADGES) private readonly badges?: EarnedBadgesPort,
  ) {}

  /** Score one organizer and apply the decision. Rejects when a signal source cannot answer. */
  async recompute(userId: string, now: Date = new Date()): Promise<OrganizerReputationRow> {
    const [scoring, superOrganizer, featured] = await Promise.all([
      this.config.get('group.reputation_scoring'),
      this.config.get('group.super_organizer_criteria'),
      this.config.get('group.featured_organizer_criteria'),
    ]);
    const since = new Date(now.getTime() - scoring.windowDays * DAY_MS);
    const signals = await this.signals.organizerSignals(userId, since, now);
    const scored = scoreOrganizer(signals, scoring);

    const saved = await this.insights.transaction(async (manager) => {
      const current = await this.insights.lockReputation(userId, manager);
      const decision = decideRecognition(
        scored,
        signals,
        { superOrganizer, featured },
        {
          superOrganizer: current?.superOrganizer ?? false,
          featured: current?.featured ?? false,
          suppressed: current?.suppressed ?? false,
        },
      );
      await this.insights.saveReputation(
        {
          userId,
          score: scored.score,
          components: { ...scored.components },
          eventsHeld: signals.eventsHeld,
          eventsCancelled: signals.eventsCancelled,
          ratingCount: signals.ratingCount,
          groupsRun: signals.groupsRun,
          activeMembers: signals.activeMembers,
          superOrganizer: decision.superOrganizer,
          featured: decision.featured,
          computedAt: now,
        },
        manager,
      );
      return this.insights.reputationOf(userId, manager);
    });
    /* c8 ignore next -- the row was just written. */
    if (saved === undefined) throw new ReputationNotFoundError(userId);

    await this.setBadge(
      userId,
      saved.superOrganizer,
      saved.superOrganizer
        ? `Organizer quality score ${saved.score} met the Super Organizer criteria.`
        : `Organizer quality score ${saved.score} no longer meets the Super Organizer criteria.`,
    );
    return saved;
  }

  /**
   * The nightly pass: every organizer a source knows, plus every account that
   * holds a recognition now (so somebody who stopped organizing loses it).
   * If the population itself cannot be listed the pass is abandoned.
   */
  async recomputeAll(now: Date = new Date()): Promise<{ scored: number; failed: number }> {
    const known = await this.signals.organizerIds();
    const recognised = await this.insights.recognisedIds();
    let scored = 0;
    let failed = 0;
    for (const userId of new Set([...known, ...recognised])) {
      try {
        await this.recompute(userId, now);
        scored += 1;
      } catch (error) {
        failed += 1;
        this.logger.error(`could not score organizer ${userId}: ${messageOf(error)}`);
      }
    }
    return { scored, failed };
  }

  /** What anybody may see. An unscored account holds nothing. */
  async recognitionOf(userId: string): Promise<OrganizerRecognition> {
    const row = await this.insights.reputationOf(userId);
    return {
      userId,
      superOrganizer: row?.superOrganizer ?? false,
      featured: row?.featured ?? false,
    };
  }

  async featuredOrganizers(): Promise<OrganizerRecognition[]> {
    return (await this.insights.featured(FEATURED_LIST_MAX)).map((row) => ({
      userId: row.userId,
      superOrganizer: row.superOrganizer,
      featured: row.featured,
    }));
  }

  async adminPage(
    limit: number,
    offset: number,
  ): Promise<{ items: AdminOrganizerReputation[]; total: number }> {
    const { rows, total } = await this.insights.page(limit, offset);
    return { items: rows.map((row) => toAdminView(row)), total };
  }

  async adminView(userId: string): Promise<AdminOrganizerReputation> {
    const row = await this.insights.reputationOf(userId);
    if (row === undefined) throw new ReputationNotFoundError(userId);
    return toAdminView(row);
  }

  /** §10's revocation: no recognition until restored. Audited in its transaction. */
  async suppress(
    actorId: string,
    userId: string,
    reason: string,
  ): Promise<AdminOrganizerReputation> {
    await this.insights.transaction(async (manager) => {
      const before = await this.insights.lockReputation(userId, manager);
      await this.insights.setSuppressed(userId, { reason, by: actorId }, manager);
      await this.audit.record(
        {
          actorId,
          action: GROUP_AUDIT_ACTIONS.reputationSuppress,
          entityType: GROUP_ENTITY_TYPES.organizerReputation,
          entityId: userId,
          before:
            before === undefined
              ? null
              : {
                  superOrganizer: before.superOrganizer,
                  featured: before.featured,
                  suppressed: before.suppressed,
                },
          after: { superOrganizer: false, featured: false, suppressed: true, reason },
        },
        manager,
      );
    });
    await this.setBadge(userId, false, `Recognition revoked by an administrator: ${reason}`);
    return this.adminView(userId);
  }

  async restore(
    actorId: string,
    userId: string,
    reason: string,
  ): Promise<AdminOrganizerReputation> {
    await this.insights.transaction(async (manager) => {
      const before = await this.insights.lockReputation(userId, manager);
      if (before === undefined) throw new ReputationNotFoundError(userId);
      await this.insights.setSuppressed(userId, null, manager);
      await this.audit.record(
        {
          actorId,
          action: GROUP_AUDIT_ACTIONS.reputationRestore,
          entityType: GROUP_ENTITY_TYPES.organizerReputation,
          entityId: userId,
          before: { suppressed: before.suppressed, reason: before.suppressedReason },
          after: { suppressed: false, reason },
        },
        manager,
      );
    });
    try {
      await this.recompute(userId);
    } catch (error) {
      this.logger.warn(
        `restored ${userId}; rescoring waits for the nightly run: ${messageOf(error)}`,
      );
    }
    return this.adminView(userId);
  }

  private async setBadge(userId: string, earned: boolean, reason: string): Promise<void> {
    if (this.badges === undefined) return;
    try {
      await this.badges.setEarned(userId, 'super_organizer', earned, reason);
    } catch (error) {
      this.logger.error(
        `could not ${earned ? 'award' : 'revoke'} Super Organizer for ${userId}: ${messageOf(error)}`,
      );
    }
  }
}

function toAdminView(row: OrganizerReputationRow): AdminOrganizerReputation {
  const component = (key: string): number | null => {
    const value = row.components[key];
    return typeof value === 'number' ? value : null;
  };
  return {
    userId: row.userId,
    score: row.score,
    components: {
      rating: component('rating'),
      activity: component('activity'),
      reliability: component('reliability'),
      community: component('community'),
    },
    eventsHeld: row.eventsHeld,
    eventsCancelled: row.eventsCancelled,
    ratingCount: row.ratingCount,
    groupsRun: row.groupsRun,
    activeMembers: row.activeMembers,
    superOrganizer: row.superOrganizer,
    featured: row.featured,
    suppressed: row.suppressed,
    suppressedReason: row.suppressedReason,
    computedAt: row.computedAt.toISOString(),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
