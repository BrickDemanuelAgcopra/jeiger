/**
 * What Trust & Safety erases and exports for one person (`AUTH-6`, `TS-1`).
 *
 * Four kinds of row carry an account id and they do **not** all mean the same
 * thing when that person asks to be forgotten. Getting this split wrong in
 * either direction is a serious failure, so each is argued:
 *
 * 1. **Reports they filed — deleted.** A report carries `reporter_id`, and
 *    leaving it would leave a record of who complained about what. This is the
 *    position `SocialDataRightsContributor` takes towards `user_reports` and it
 *    is the same trade: the case keeps the *substance* of the complaint, and
 *    loses who made it.
 *
 * 2. **Restrictions against them — deleted.** The row is keyed by an account
 *    that is about to stop existing, and a restriction against an id nothing
 *    resolves protects nobody.
 *
 * 3. **Cases about them — kept, and this is the important one.** A moderation
 *    case is not personal data the subject controls; it is the platform's
 *    record of a decision it made, usually *because* of harm to somebody else,
 *    and it is the evidence that decision rested on. Deleting it would make
 *    "delete my account" a way to erase a ban and come back clean, which is the
 *    single most obvious abuse of a data-rights endpoint.
 *
 * 4. **Detections about them — split** (P85b). A `trust_detections` row that
 *    opened a case is part of the record of that decision and is kept with it,
 *    for reason 3. One that opened **no** case is a machine's unacted guess
 *    about somebody who has asked to be forgotten, and there is nothing to
 *    weigh against deleting it, so it goes. Its `detection_feedback` follows by
 *    cascade.
 *
 *    What is deleted from case 3 is the *reporter* pointer: `cases.reporter_id` is
 *    nulled where it names this person, for reason 1. The case, its evidence
 *    and its actions stay, keyed by an `entity_id` that no longer resolves to
 *    anybody — which is what makes it a record of a decision rather than a
 *    record of a person.
 *
 * The lawful basis for keeping 3 is the platform's legitimate interest in
 * enforcing its own terms and in protecting other users, which is what every
 * comparable regime provides for. It is stated here because a reader of this
 * file should not have to infer it, and recorded in PRD §12 because it is a
 * decision a lawyer should confirm rather than one an engineer should make
 * alone.
 *
 * Idempotent throughout: a redelivered erasure finds nothing and succeeds,
 * which is what `ErasureService`'s retry needs.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { CaseStore } from './cases/case.store.js';
import { CaseRow } from './entities/case.entity.js';
import { RestrictionStore } from './enforcement/restriction.store.js';
import { ReportStore } from './reports/report.store.js';
import { DetectionStore } from './detections/detection.store.js';

/** How many cases an export carries. An export is a document, not a database. */
const EXPORT_LIMIT = 500;

@Injectable()
export class TrustDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: DataRightsRegistry,
    private readonly cases: CaseStore,
    private readonly reports: ReportStore,
    private readonly restrictions: RestrictionStore,
    private readonly detections: DetectionStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'trust',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.dataSource.transaction(async (manager) => {
      const reports = await this.reports.deleteBy(userId, manager);
      const restrictions = await this.restrictions.deleteFor(userId, manager);
      // P85b. Unfiled findings go; the ones that opened a case stay with it.
      const detections = await this.detections.eraseUnfiledFor(userId, manager);
      const detectionsKept = await this.detections.filedCountFor(userId, manager);

      // The pointer, not the case. See reason 3 in the header.
      const anonymised = await manager
        .createQueryBuilder()
        .update(CaseRow)
        .set({ reporterId: null })
        .where('reporter_id = :userId', { userId })
        .execute();

      return {
        removed: { reports, user_restrictions: restrictions, trust_detections: detections },
        retained: {
          cases_reporter_anonymised: anonymised.affected ?? 0,
          trust_detections_filed: detectionsKept,
        },
      };
    });
  }

  /**
   * What this person is entitled to a copy of.
   *
   * Their own reports in full, and the cases *about* them in a summarised form:
   * the decision, when, and why. Not the evidence — which is largely other
   * people's accounts of what happened — and not the moderators' notes, which
   * are internal deliberation rather than a record about the subject. The line
   * is the one §38's support console draws for the same rows.
   */
  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [filed, cases, restrictions] = await Promise.all([
      this.reports.listBy(userId, EXPORT_LIMIT, 0),
      this.cases.historyFor('user', userId, EXPORT_LIMIT),
      this.restrictions.listAll(userId, EXPORT_LIMIT),
    ]);

    return {
      reportsFiled: filed[0].map((row) => ({
        entityType: row.entityType,
        reason: row.reason,
        note: row.note,
        state: row.state,
        createdAt: row.createdAt.toISOString(),
      })),
      casesAbout: cases.map((row) => ({
        status: row.status,
        reason: row.reasonId,
        actions: row.actionsJson.map((action) => ({
          action: action.action,
          reason: action.reason,
          at: action.at,
        })),
        appealStatus: row.appealStatus,
        createdAt: row.createdAt.toISOString(),
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
      })),
      restrictions: restrictions.map((row) => ({
        kind: row.kind,
        reason: row.reason,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        liftedAt: row.liftedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
