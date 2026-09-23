import 'server-only';

/**
 * The Trust & Safety console's reads (`TS-1`, `TS-2`, feature map §38, §40).
 *
 * ## The queue is already narrowed to this operator's desks, at the API
 *
 * `GET /admin/cases` filters by what the caller may work and answers `queues`
 * saying which those are. So this module never asks "which desks may I see" —
 * the answer arrives with the data, and a console that computed it separately
 * would be a second implementation of `CASE_QUEUE_PERMISSION`.
 *
 * An **empty** `queues` is a console with nothing on it rather than an error,
 * and the screen says which of the two it is looking at: no desks, or no work.
 *
 * ## `allowedActions` is the API's answer and the only one the screen uses
 *
 * `ENFORCEMENT_PERMISSION` maps each of the thirteen enforcement actions onto a
 * permission that already exists in the RBAC catalogue, and the case detail
 * resolves it per operator. Drawing buttons from anything else — a role list, a
 * guess — would offer an action the API then refuses, which on a moderation
 * screen means a moderator who thinks they have acted and has not.
 */

import {
  CaseQueueSchema,
  CaseSchema,
  DetectionModelSchema,
  ENFORCEMENT_ACTIONS,
  TrustDetectionSchema,
  TrustDetectorSchema,
  type CaseQueue,
  type CaseStatus,
  type DetectionVerdict,
  type EnforcementAction,
  type ReportState,
  type TrustDetector,
} from '@jeiger/contracts';
import { z } from 'zod';

import { DETECTION_PAGE_SIZE, DETECTION_WINDOW_DAYS } from '@/lib/detections-console';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/**
 * One case, as `presentCase` shapes it for the list.
 *
 * Derived from `CaseSchema` with `.pick()` rather than restated: the row is the
 * contract's, minus the four fields the list deliberately omits — `evidence`
 * and `notes`, which belong to the detail, and the appeal's reason and count,
 * which the appeals screen reads. A restated object would be a second place for
 * `priority` to stop being an enum.
 */
const CaseRowSchema = CaseSchema.pick({
  id: true,
  entityType: true,
  entityId: true,
  reporterId: true,
  reasonId: true,
  priority: true,
  assigneeId: true,
  status: true,
  queue: true,
  tier: true,
  reportCount: true,
  actions: true,
  appealStatus: true,
  createdAt: true,
  resolvedAt: true,
});

export type AdminCase = z.infer<typeof CaseRowSchema>;

export interface CaseListQuery {
  readonly status?: CaseStatus | undefined;
  readonly queue?: CaseQueue | undefined;
  readonly entityType?: string | undefined;
  readonly mine?: boolean | undefined;
  readonly includeClosed?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export const CASE_PAGE_SIZE = 25;

export interface CaseList {
  readonly items: readonly AdminCase[];
  readonly total: number;
  /** The desks this operator may work. Empty is a console with nothing on it. */
  readonly queues: readonly CaseQueue[];
}

export async function listCases(query: CaseListQuery = {}): Promise<ReadResult<CaseList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/cases${queryString({
        status: query.status,
        queue: query.queue,
        entityType: query.entityType,
        mine: query.mine === undefined ? undefined : String(query.mine),
        includeClosed: query.includeClosed === undefined ? undefined : String(query.includeClosed),
        limit: query.limit ?? CASE_PAGE_SIZE,
        offset: query.offset ?? 0,
      })}`,
    ),
    z.object({
      items: z.array(CaseRowSchema),
      total: z.number(),
      queues: z.array(CaseQueueSchema),
    }),
  );
}

/** One case with its reports, evidence, notes and the actions this operator may take. */
export interface CaseDetail extends AdminCase {
  readonly notes: readonly { authorId: string | null; body: string; at: string }[];
  readonly evidence: readonly unknown[];
  readonly reports: readonly {
    id: string;
    reporterId: string | null;
    reason: string;
    note: string | null;
    state: ReportState;
    createdAt: string;
  }[];
  readonly allowedActions: readonly EnforcementAction[];
}

export async function caseDetail(caseId: string): Promise<ReadResult<CaseDetail>> {
  return readApi<CaseDetail>(`/admin/cases/${encodeURIComponent(caseId)}`);
}

/** Appeals waiting on a decision, oldest first — an appeal has no priority of its own. */
export async function listAppeals(): Promise<ReadResult<CaseList>> {
  return parsed(
    await readApi<unknown>(`/admin/appeals${queryString({ limit: CASE_PAGE_SIZE })}`),
    z.object({
      items: z.array(CaseRowSchema),
      total: z.number(),
      queues: z.array(CaseQueueSchema),
    }),
  );
}

/** One approval queue that is not a case, as its owning module reports it. */
export interface ModerationQueueRow {
  readonly queue: string;
  readonly label: string;
  readonly path: string;
  /** `null` when the contributor could not answer — an error, not a zero. */
  readonly pending: number | null;
  readonly error: string | null;
}

/**
 * The board of approval queues that are **not** cases.
 *
 * Contributed by the modules that own them, so it grows as modules arrive
 * rather than by anybody editing a list here. A queue whose contributor could
 * not answer reports `pending: null` with an error rather than a zero — a
 * to-do list that silently omits work is worse than one that says a section is
 * broken.
 */
export async function moderationBoard(): Promise<ReadResult<ModerationQueueRow[]>> {
  const result = await readApi<{ queues: ModerationQueueRow[] }>('/admin/moderation/queues');
  return result.ok ? { ok: true, data: result.data.queues } : result;
}

/** Everything ever imposed on one account, live or lifted. */
export interface RestrictionRow {
  readonly kind: string;
  readonly reason: string;
  readonly caseId: string | null;
  readonly imposedBy: string | null;
  readonly expiresAt: string | null;
  readonly liftedAt: string | null;
  readonly liftedBy: string | null;
  readonly createdAt: string;
}

export async function restrictionsFor(userId: string): Promise<ReadResult<RestrictionRow[]>> {
  return readApi<RestrictionRow[]>(`/admin/restrictions/users/${encodeURIComponent(userId)}`);
}

/** The thirteen actions, for a screen that explains the ladder. */
export { ENFORCEMENT_ACTIONS };

/* ------------------------------------------------- automated detection (P85e) */

/*
 * `/admin/trust/detections` — feature map §31 row 4's "Model config,
 * thresholds, feedback dashboards, ML admin", and §40's T&S ▸
 * Spam/Fraud/Deception.
 *
 * Parsed with the contracts schemas rather than cast. `TrustDetectionSchema`
 * and `DetectionModelSchema` are `.strict()` and, until this module, nothing
 * had ever parsed with either — which is the state P51 named and P85c found
 * again in `ReviewSchema`: a strict schema nobody parses with has already
 * drifted, and the only way to find out is to be its first reader.
 *
 * The console **reads and measures and cannot act**. There is no case decision
 * here and no enforcement: a detection is a case waiting to be opened, and
 * opening it is the Moderation Queue's, behind that desk's own permission. The
 * two writes this module's actions perform are saying a detector was wrong, and
 * versioning the weights it scores with.
 */

const DetectorTallySchema = z
  .object({
    detector: TrustDetectorSchema,
    detections: z.number(),
    filed: z.number(),
    falsePositives: z.number(),
    truePositives: z.number(),
    /**
     * `null` where nobody has judged a finding.
     *
     * Kept nullable all the way to the screen rather than coerced to `0`,
     * because the two say opposite things: `0` is "this detector has never been
     * wrong" and `null` is "nobody has checked". An unmeasured detector
     * reporting a reassuring zero is the failure the API's own comment names.
     */
    falsePositiveRate: z.number().nullable(),
  })
  .strict();

export type DetectorTally = z.infer<typeof DetectorTallySchema>;

const DetectorDashboardSchema = z
  .object({
    detectors: z.array(DetectorTallySchema),
    days: z.number(),
    /** The live `trust.detector_thresholds`, so counts sit beside their numbers. */
    thresholds: z.record(z.string(), z.number()),
    flagThresholds: z.record(z.string(), z.number()),
  })
  .strict();

export type DetectorDashboard = z.infer<typeof DetectorDashboardSchema>;

export async function detectorDashboard(
  days: number = DETECTION_WINDOW_DAYS,
): Promise<ReadResult<DetectorDashboard>> {
  return parsed(
    await readApi<unknown>(`/admin/trust/detections/dashboard${queryString({ days })}`),
    DetectorDashboardSchema,
  );
}

export interface DetectionListQuery {
  readonly detector?: TrustDetector | undefined;
  readonly filed?: boolean | undefined;
  readonly verdict?: DetectionVerdict | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

const DetectionPageSchema = z
  .object({ items: z.array(TrustDetectionSchema), total: z.number() })
  .strict();

export type DetectionPage = z.infer<typeof DetectionPageSchema>;

export async function listDetections(
  query: DetectionListQuery = {},
): Promise<ReadResult<DetectionPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/trust/detections${queryString({
        detector: query.detector,
        filed: query.filed === undefined ? undefined : String(query.filed),
        verdict: query.verdict,
        limit: query.limit ?? DETECTION_PAGE_SIZE,
        offset: query.offset ?? 0,
      })}`,
    ),
    DetectionPageSchema,
  );
}

const DetectionModelHistorySchema = z
  .object({
    key: z.string(),
    versions: z.array(DetectionModelSchema),
    /** The parameters in force while no version is active — the catalogued default. */
    catalogued: z.unknown(),
  })
  .strict();

export type DetectionModelHistory = z.infer<typeof DetectionModelHistorySchema>;

export async function detectionModelHistory(
  key: string,
): Promise<ReadResult<DetectionModelHistory>> {
  return parsed(
    await readApi<unknown>(`/admin/trust/detections/models/${encodeURIComponent(key)}`),
    DetectionModelHistorySchema,
  );
}

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}
