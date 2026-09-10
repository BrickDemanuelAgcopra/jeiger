/**
 * What Trust & Safety contributes to the support console (feature map §38).
 *
 * Two of §38's nine panels are this module's rows: **moderation history** and
 * **appeals**. Both are registered here rather than being read directly by the
 * console, even though the console lives in this same module — because the
 * console fans out over a registry and a panel that skipped it would be a panel
 * with different failure behaviour from the other eight.
 *
 * ## Moderation history is three things, and a support agent needs all three
 *
 * A case *about* this account, a report *filed by* this account, and the
 * restrictions in force. The third is the one an agent is usually looking for —
 * "why can this person not send messages" — and it is the one that would be
 * invisible if history were only a list of cases: a restriction outlives the
 * case that imposed it, and a lifted one still matters.
 *
 * Reports *filed by* the account are included and reports *about* it are not.
 * The distinction is the one `SocialDataRightsContributor` draws: what this
 * person said is theirs, and what other people said about them is a case, shown
 * as a case.
 *
 * ## It is behind `permission.case.read`
 *
 * Which Customer Support holds and the Read-only Auditor derives. Neither can
 * decide anything from this panel; both can see why an account is in the state
 * it is in.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { CaseStore } from './cases/case.store.js';
import { RestrictionService } from './enforcement/restriction.service.js';
import { ReportStore } from './reports/report.store.js';
import { SupportConsoleRegistry } from './support/support-console.registry.js';

/** How much history a panel shows. A console page, not an export. */
const HISTORY_LIMIT = 50;

@Injectable()
export class TrustSupportContributor implements OnModuleInit {
  constructor(
    private readonly registry: SupportConsoleRegistry,
    private readonly cases: CaseStore,
    private readonly reports: ReportStore,
    private readonly restrictions: RestrictionService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      section: 'moderation',
      permission: 'permission.case.read',
      load: async (userId) => this.moderation(userId),
    });

    this.registry.register({
      section: 'appeals',
      permission: 'permission.case.read',
      load: async (userId) => this.appeals(userId),
    });
  }

  private async moderation(userId: string): Promise<unknown> {
    const [cases, filed, restrictions] = await Promise.all([
      this.cases.historyFor('user', userId, HISTORY_LIMIT),
      this.reports.listBy(userId, HISTORY_LIMIT, 0),
      this.restrictions.history(userId, HISTORY_LIMIT),
    ]);

    return {
      cases: cases.map((row) => ({
        id: row.id,
        status: row.status,
        priority: row.priority,
        queue: row.queue,
        reason: row.reasonId,
        reportCount: row.reportCount,
        // The actions, without the moderators' private notes — a support agent
        // needs to know an account was warned, not to read the internal
        // discussion about it.
        actions: row.actionsJson.map((action) => ({
          action: action.action,
          reason: action.reason,
          at: action.at,
          delivered: action.delivered,
        })),
        createdAt: row.createdAt.toISOString(),
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
      })),
      reportsFiled: filed[0].map((row) => ({
        id: row.id,
        entityType: row.entityType,
        reason: row.reason,
        state: row.state,
        createdAt: row.createdAt.toISOString(),
      })),
      restrictions: restrictions.map((row) => ({
        kind: row.kind,
        reason: row.reason,
        caseId: row.caseId,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        liftedAt: row.liftedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  private async appeals(userId: string): Promise<unknown> {
    const cases = await this.cases.historyFor('user', userId, HISTORY_LIMIT);

    return cases
      .filter((row) => row.appealStatus !== 'none')
      .map((row) => ({
        caseId: row.id,
        appealStatus: row.appealStatus,
        appealReason: row.appealReason,
        appealCount: row.appealCount,
        appealedAt: row.appealedAt?.toISOString() ?? null,
        caseStatus: row.status,
      }));
  }
}
