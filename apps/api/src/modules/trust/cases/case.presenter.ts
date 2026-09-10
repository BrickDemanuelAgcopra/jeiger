/**
 * A `cases` row as the admin console renders it.
 *
 * One function, in one file, because three controllers show a case — the queue,
 * the appeals desk and the support dossier — and three copies of a mapping is
 * three places a field can be added to one and forgotten in the others. It is
 * also the one place that decides what a case response does **not** carry:
 *
 * - **not `notes`** — moderators' internal deliberation, added only by the
 *   detail route, which is behind `permission.case.read` and is a deliberate
 *   act rather than a list rendering;
 * - **not `evidence_json`** — for the same reason, and because a queue page
 *   showing every reporter's attachments would be a page of other people's
 *   accounts of what happened;
 * - **not `appeal_reason`** — the subject's own words, shown on the appeal, not
 *   on every row of a list.
 */

import type { CaseResponse } from '../dto/admin-trust.dto.js';
import type { CaseRow } from '../entities/case.entity.js';

export function presentCase(row: CaseRow): CaseResponse {
  return {
    id: row.id,
    entityType: row.entityType,
    entityId: row.entityId,
    reporterId: row.reporterId,
    reasonId: row.reasonId,
    priority: row.priority,
    assigneeId: row.assigneeId,
    status: row.status,
    queue: row.queue,
    tier: row.tier,
    reportCount: row.reportCount,
    actions: row.actionsJson.map((action) => ({
      action: action.action,
      actorId: action.actorId,
      reason: action.reason,
      targetId: action.targetId ?? null,
      expiresAt: action.expiresAt ?? null,
      delivered: action.delivered,
      at: action.at,
    })),
    appealStatus: row.appealStatus,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  };
}
