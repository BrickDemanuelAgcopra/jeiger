/**
 * A case opened by a rule rather than a person — the seam an automated
 * detector files through (`TS-3`'s shape, first used by `RPS-7`'s cheat scan;
 * P64, ADR-072).
 *
 * `TRUST_REPORTS` is a *report*: it takes a reporter, refuses a self-report,
 * counts against `trust.report_rate_per_day` and writes a `reports` row. None
 * of that fits a finding a job produced — there is no reporter, no rate to
 * limit, and a `reports` row would record a person who does not exist.
 * `cases.reporter_id` was made nullable for exactly this ("a case can be
 * opened by a policy scan or by a moderator"), and this port is the one way
 * to reach that.
 *
 * What it does: route by entity type and reason through the same
 * `CaseRoutingService` a report uses (so an administrator's routing rules
 * apply to a detection too), open or attach to the entity's open case with a
 * `NULL` reporter, and append the detector's evidence under the case's
 * ceiling. What it never does: decide. The finding is a case in a queue, and
 * `TS-2`'s actions are the moderator's.
 *
 * `note` is the detector's own sentence and is stored as `text` evidence —
 * numbers and facts, never a verdict, because it is shown beside the reports
 * people wrote.
 */

import type { CaseEntityType, CaseEvidence } from '@jeiger/contracts';

export interface TrustDetectionInput {
  readonly entityType: CaseEntityType;
  readonly entityId: string;
  /** A `report_reasons` catalogue key, or any key while the catalogue is empty. */
  readonly reason: string;
  /** Which rule found it — recorded on the evidence, e.g. `rps.cheat_scan`. */
  readonly detector: string;
  /** One sentence of fact. */
  readonly note: string;
  readonly evidence?: readonly Pick<CaseEvidence, 'kind' | 'refId' | 'value'>[];
}

export interface FiledTrustDetection {
  readonly caseId: string;
  /** False when the entity already had an open case the finding was attached to. */
  readonly opened: boolean;
}

export interface TrustDetectionsPort {
  /** Never refuses on the reporter's rules; throws only on a database failure. */
  open(input: TrustDetectionInput): Promise<FiledTrustDetection>;
}

export const TRUST_DETECTIONS = Symbol.for('jeiger:trust:detections');
