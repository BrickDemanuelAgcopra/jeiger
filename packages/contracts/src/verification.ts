/**
 * Person verification — `VER-1` (P70 · TASK-070, ADR-078).
 *
 * Feature map §30 row 1: "Photo/selfie verification (mandatory by region),
 * badge, auto compare + human review, retries, rejection, risk-triggered,
 * under-age detection, ask match to verify". Row 2: "Government ID (passport,
 * license, permit) + selfie, third-party provider (e.g., Veriff), country
 * availability, ID badge". Row 3 — business, licence and organizer
 * verification — is `VER-2` and lives in `business.ts` (`VERIFICATION_KINDS`),
 * because its workflow is a document an administrator reads, not a face.
 *
 * This file holds what the API, the web and the phone must agree about: the
 * two kinds, the state an attempt can be in, the three rules that move it
 * (`photoCompareDecision`, `idDecisionFromProvider`,
 * `verificationStartDecision`) and the wire shapes. The rules are pure so the
 * service locks, re-reads, asks, writes — and so the numbers that drive them
 * are `verification.*` config rows rather than constants.
 *
 * Three decisions the documents leave open are recorded in PRD §12 and taken
 * here conservatively:
 *
 * - **Nothing is decided by a machine until an administrator says so.** Both
 *   compare thresholds ship `null`: every selfie reaches a person, with the
 *   score beside it. An auto-approve number is a false-accept rate, which is a
 *   product and legal decision, not a default.
 * - **An under-age estimate never approves and never rejects on its own.** It
 *   is an estimate; it routes the attempt to a person and files a Trust &
 *   Safety case, which is what §30 means by "under-age detection".
 * - **No document number and no date of birth is stored.** The provider
 *   answers with both; JEIGER keeps the document's type and country and whether
 *   the holder was under age on the day, and nothing that would make this table
 *   an identity-document store (PDD §15).
 */

import { z } from 'zod';
import { AdminReasonSchema } from './admin-users.js';
import { CalendarDateSchema } from './business-hours.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/* ------------------------------------------------------------------ kinds */

/** `photo`: a selfie against the profile's photos. `id`: a document through the provider. */
export const PERSON_VERIFICATION_KINDS = ['photo', 'id'] as const;
export const PersonVerificationKindSchema = z.enum(PERSON_VERIFICATION_KINDS);
export type PersonVerificationKind = z.infer<typeof PersonVerificationKindSchema>;

/** The badge each kind earns — both catalogued `awardedBy: 'verification'` in `badges.ts`. */
export const VERIFICATION_BADGE_OF = {
  photo: 'photo_verified',
  id: 'id_verified',
} as const satisfies Record<PersonVerificationKind, string>;

/**
 * Where an attempt is.
 *
 * - `processing` — a selfie waiting for the compare job.
 * - `provider_pending` — an ID session opened at the provider, no decision yet.
 * - `review` — in the human queue.
 * - `approved` — the badge is held.
 * - `rejected` — refused, with a `rejectionCode`; counts against retries.
 * - `resubmit` — the provider asked for a better image; counts against retries.
 * - `expired` — the provider session lapsed or was abandoned; counts too.
 * - `revoked` — was approved, then taken back (risk-triggered re-verification).
 */
export const PERSON_VERIFICATION_STATUSES = [
  'processing',
  'provider_pending',
  'review',
  'approved',
  'rejected',
  'resubmit',
  'expired',
  'revoked',
] as const;
export const PersonVerificationStatusSchema = z.enum(PERSON_VERIFICATION_STATUSES);
export type PersonVerificationStatus = z.infer<typeof PersonVerificationStatusSchema>;

/** At most one of these per account and kind — a partial unique index says so. */
export const OPEN_VERIFICATION_STATUSES = [
  'processing',
  'provider_pending',
  'review',
] as const satisfies readonly PersonVerificationStatus[];

/** Attempts that failed and so count against `verification.retry_rules`. */
export const FAILED_VERIFICATION_STATUSES = [
  'rejected',
  'resubmit',
  'expired',
] as const satisfies readonly PersonVerificationStatus[];

export function isOpenVerificationStatus(status: PersonVerificationStatus): boolean {
  return (OPEN_VERIFICATION_STATUSES as readonly string[]).includes(status);
}

/**
 * Why an attempt was refused. Closed, because the person is shown it and a
 * free-text refusal would be a moderator's sentence in somebody's inbox.
 */
export const VERIFICATION_REJECTION_CODES = [
  'face_mismatch',
  'no_face',
  'multiple_faces',
  'poor_quality',
  'not_live',
  'underage',
  'document_not_accepted',
  'provider_declined',
  'other',
] as const;
export const VerificationRejectionCodeSchema = z.enum(VERIFICATION_REJECTION_CODES);
export type VerificationRejectionCode = z.infer<typeof VerificationRejectionCodeSchema>;

/**
 * The sentence each code becomes — in the notice (`reasonText`) and on the
 * verification screen, from one table so the two cannot disagree.
 */
export const VERIFICATION_REJECTION_MESSAGES: Readonly<Record<VerificationRejectionCode, string>> =
  {
    face_mismatch: 'The selfie did not match the photos on your profile.',
    no_face: 'We could not see a face in the selfie.',
    multiple_faces: 'The selfie showed more than one person.',
    poor_quality: 'The image was too blurred or too dark to check.',
    not_live: 'The selfie has to be taken live, not of another photo or screen.',
    underage: 'You have to be an adult to use JEIGER.',
    document_not_accepted: 'That document is not accepted where you are.',
    provider_declined: 'The document could not be verified.',
    other: 'The verification could not be completed.',
  };

/**
 * The identity documents the provider port can ask for. Veriff's own
 * vocabulary (`POST /v1/sessions`, `verification.document.type`), because a
 * translation table between two spellings of "passport" is a bug nobody needs.
 */
export const ID_DOCUMENT_TYPES = [
  'PASSPORT',
  'ID_CARD',
  'DRIVERS_LICENSE',
  'RESIDENCE_PERMIT',
] as const;
export const IdDocumentTypeSchema = z.enum(ID_DOCUMENT_TYPES);
export type IdDocumentType = z.infer<typeof IdDocumentTypeSchema>;

/** Which vendor verifies a document (`verification.id_provider`). */
export const ID_VERIFICATION_PROVIDERS = ['none', 'veriff'] as const;
export const IdVerificationProviderSchema = z.enum(ID_VERIFICATION_PROVIDERS);
export type IdVerificationProvider = z.infer<typeof IdVerificationProviderSchema>;

/**
 * Which vendor compares a selfie with the profile's photos
 * (`verification.face_compare_provider`). No document names one, so `none` is
 * the only value shipped and every selfie goes to a person (PRD §12 q408).
 */
export const FACE_COMPARE_PROVIDERS = ['none'] as const;
export const FaceCompareProviderSchema = z.enum(FACE_COMPARE_PROVIDERS);
export type FaceCompareProvider = z.infer<typeof FaceCompareProviderSchema>;

/* ------------------------------------------------------------ config rows */

/** `verification.photo_rules`. */
export const PhotoVerificationRulesSchema = z
  .object({
    /** A similarity at or above this approves without a person. `null`: never. */
    autoApproveAt: z.number().min(0).max(1).nullable(),
    /** A similarity below this (or no single face) rejects without a person. `null`: never. */
    autoRejectBelow: z.number().min(0).max(1).nullable(),
    /** An estimated or documented age below this is under age. */
    underageBelowYears: z.int().min(13).max(25),
  })
  .strict()
  .refine(
    (rules) =>
      rules.autoApproveAt === null ||
      rules.autoRejectBelow === null ||
      rules.autoRejectBelow < rules.autoApproveAt,
    { message: 'autoRejectBelow must be lower than autoApproveAt', path: ['autoRejectBelow'] },
  );
export type PhotoVerificationRules = z.infer<typeof PhotoVerificationRulesSchema>;

export const DEFAULT_PHOTO_VERIFICATION_RULES: PhotoVerificationRules = {
  autoApproveAt: null,
  autoRejectBelow: null,
  underageBelowYears: 18,
};

/** `verification.retry_rules`: failed attempts per kind within a rolling window. */
export const VerificationRetryRulesSchema = z
  .object({
    maxAttempts: z.int().min(1).max(50),
    windowDays: z.int().min(1).max(365),
  })
  .strict();
export type VerificationRetryRules = z.infer<typeof VerificationRetryRulesSchema>;

/* ------------------------------------------------------------- the rules */

/** What a face-compare provider answers. `available: false` is "could not compare". */
export type FaceCompareResult =
  | { readonly available: false }
  | {
      readonly available: true;
      /** 0..1, how alike the selfie is to the profile's photos. */
      readonly similarity: number;
      /** Faces found in the selfie. */
      readonly faces: number;
      /** The provider's age estimate, when it gives one. */
      readonly estimatedAgeYears: number | null;
    };

export interface PhotoCompareDecision {
  readonly outcome: 'approve' | 'reject' | 'review';
  readonly rejectionCode: VerificationRejectionCode | null;
  /** True files a Trust & Safety case whatever the outcome. */
  readonly underage: boolean;
  /** Short, stable reasons for the reviewer. */
  readonly reasons: readonly string[];
}

/**
 * What happens to a selfie once it has been compared.
 *
 * Order matters and is the whole rule: an under-age estimate goes to a person
 * before anything else is looked at, a result that is not one face is a
 * rejection only where automatic rejection is on, and a threshold that is
 * `null` never decides.
 */
export function photoCompareDecision(
  result: FaceCompareResult,
  rules: PhotoVerificationRules,
): PhotoCompareDecision {
  if (!result.available) {
    return {
      outcome: 'review',
      rejectionCode: null,
      underage: false,
      reasons: ['compare_unavailable'],
    };
  }

  if (result.estimatedAgeYears !== null && result.estimatedAgeYears < rules.underageBelowYears) {
    return {
      outcome: 'review',
      rejectionCode: null,
      underage: true,
      reasons: ['underage_estimate'],
    };
  }

  if (result.faces !== 1) {
    const code: VerificationRejectionCode = result.faces === 0 ? 'no_face' : 'multiple_faces';
    return rules.autoRejectBelow === null
      ? { outcome: 'review', rejectionCode: null, underage: false, reasons: [code] }
      : { outcome: 'reject', rejectionCode: code, underage: false, reasons: [code] };
  }

  if (rules.autoApproveAt !== null && result.similarity >= rules.autoApproveAt) {
    return {
      outcome: 'approve',
      rejectionCode: null,
      underage: false,
      reasons: ['similarity_high'],
    };
  }
  if (rules.autoRejectBelow !== null && result.similarity < rules.autoRejectBelow) {
    return {
      outcome: 'reject',
      rejectionCode: 'face_mismatch',
      underage: false,
      reasons: ['similarity_low'],
    };
  }
  return {
    outcome: 'review',
    rejectionCode: null,
    underage: false,
    reasons: ['similarity_between'],
  };
}

/** Whole years between a `YYYY-MM-DD` birthday and an instant, counted in UTC. */
export function ageOn(dateOfBirth: string, now: Date): number {
  const [year, month, day] = dateOfBirth.split('-').map(Number) as [number, number, number];
  let age = now.getUTCFullYear() - year;
  const beforeBirthday =
    now.getUTCMonth() + 1 < month || (now.getUTCMonth() + 1 === month && now.getUTCDate() < day);
  if (beforeBirthday) age -= 1;
  return age;
}

/** The six statuses Veriff's decision webhook sends (`verification.status`). */
export const PROVIDER_DECISION_STATUSES = [
  'approved',
  'declined',
  'resubmission_requested',
  'review',
  'expired',
  'abandoned',
] as const;
export type ProviderDecisionStatus = (typeof PROVIDER_DECISION_STATUSES)[number];

export interface IdProviderDecision {
  readonly status: Extract<
    PersonVerificationStatus,
    'approved' | 'rejected' | 'resubmit' | 'expired' | 'review'
  >;
  readonly rejectionCode: VerificationRejectionCode | null;
  readonly underage: boolean;
}

/**
 * A provider's decision, as JEIGER's status.
 *
 * The date of birth is read here and nowhere else, and only to answer "under
 * age on the day": a document that says so is a rejection and a case, whatever
 * the provider decided about the document itself.
 */
export function idDecisionFromProvider(
  status: ProviderDecisionStatus,
  dateOfBirth: string | null,
  now: Date,
  rules: Pick<PhotoVerificationRules, 'underageBelowYears'>,
): IdProviderDecision {
  const underage =
    dateOfBirth !== null &&
    CalendarDateSchema.safeParse(dateOfBirth).success &&
    ageOn(dateOfBirth, now) < rules.underageBelowYears;

  if (underage) return { status: 'rejected', rejectionCode: 'underage', underage: true };

  switch (status) {
    case 'approved':
      return { status: 'approved', rejectionCode: null, underage: false };
    case 'declined':
      return { status: 'rejected', rejectionCode: 'provider_declined', underage: false };
    case 'resubmission_requested':
      return { status: 'resubmit', rejectionCode: 'poor_quality', underage: false };
    case 'review':
      return { status: 'review', rejectionCode: null, underage: false };
    case 'expired':
    case 'abandoned':
      return { status: 'expired', rejectionCode: null, underage: false };
  }
}

/** One attempt, as far as the start rule needs to know. */
export interface VerificationHistoryEntry {
  readonly status: PersonVerificationStatus;
  readonly createdAt: Date;
}

export type VerificationStartBlock = 'in_progress' | 'already_verified' | 'retry_limit';

export type VerificationStartDecision =
  | { readonly allowed: true; readonly remaining: number }
  | {
      readonly allowed: false;
      readonly reason: VerificationStartBlock;
      /** When `retry_limit`, the instant the oldest counted failure leaves the window. */
      readonly retryAt: Date | null;
    };

/**
 * May this account start another attempt of this kind now?
 *
 * An open attempt is the same question already being asked; an approved one
 * is an answer already given (a risk-triggered re-verification turns it into
 * `revoked`, which is what reopens the door). Failures inside the rolling
 * window count; `revoked` does not — a re-verification the platform asked for
 * must not cost the person a retry.
 */
export function verificationStartDecision(
  history: readonly VerificationHistoryEntry[],
  rules: VerificationRetryRules,
  now: Date,
): VerificationStartDecision {
  if (history.some((entry) => isOpenVerificationStatus(entry.status))) {
    return { allowed: false, reason: 'in_progress', retryAt: null };
  }
  if (history.some((entry) => entry.status === 'approved')) {
    return { allowed: false, reason: 'already_verified', retryAt: null };
  }

  const windowMs = rules.windowDays * 86_400_000;
  const failures = history
    .filter(
      (entry) =>
        (FAILED_VERIFICATION_STATUSES as readonly string[]).includes(entry.status) &&
        now.getTime() - entry.createdAt.getTime() < windowMs,
    )
    .map((entry) => entry.createdAt.getTime())
    .toSorted((a, b) => a - b);

  if (failures.length >= rules.maxAttempts) {
    const oldestCounted =
      failures[failures.length - rules.maxAttempts] ?? failures[0] ?? now.getTime();
    return { allowed: false, reason: 'retry_limit', retryAt: new Date(oldestCounted + windowMs) };
  }
  return { allowed: true, remaining: rules.maxAttempts - failures.length };
}

/* ------------------------------------------------------------ wire shapes */

export const StartPhotoVerificationSchema = z
  .object({
    /** A media item uploaded with `ownerType: 'verification'` and the caller's own id. */
    selfieMediaId: IdSchema,
  })
  .strict();
export type StartPhotoVerification = z.infer<typeof StartPhotoVerificationSchema>;

export const StartIdVerificationSchema = z
  .object({
    documentType: IdDocumentTypeSchema,
  })
  .strict();
export type StartIdVerification = z.infer<typeof StartIdVerificationSchema>;

/** Where to send the person to finish at the provider. Shown once; nothing else carries it. */
export const IdVerificationSessionSchema = z
  .object({
    attemptId: IdSchema,
    url: z.url({ protocol: /^https$/u }),
  })
  .strict();
export type IdVerificationSession = z.infer<typeof IdVerificationSessionSchema>;

/** One attempt, as its owner sees it. */
export const PersonVerificationAttemptSchema = z
  .object({
    id: IdSchema,
    kind: PersonVerificationKindSchema,
    status: PersonVerificationStatusSchema,
    rejectionCode: VerificationRejectionCodeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    decidedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type PersonVerificationAttempt = z.infer<typeof PersonVerificationAttemptSchema>;

export const VERIFICATION_BLOCKED_REASONS = [
  'unavailable',
  'in_progress',
  'already_verified',
  'retry_limit',
] as const;

const KindSummaryShape = {
  /** The kind's flag is on for this caller (country availability). */
  available: z.boolean(),
  /** The account holds the kind's badge. */
  verified: z.boolean(),
  latest: PersonVerificationAttemptSchema.nullable(),
  canStart: z.boolean(),
  blockedReason: z.enum(VERIFICATION_BLOCKED_REASONS).nullable(),
  retryAt: IsoDateTimeSchema.nullable(),
};

/** `GET /me/verification`. */
export const MyVerificationSchema = z
  .object({
    photo: z
      .object({
        ...KindSummaryShape,
        /** Date Mode needs a photo verification in this region (`photo_verification_required`). */
        requiredForDateMode: z.boolean(),
      })
      .strict(),
    id: z
      .object({
        ...KindSummaryShape,
        /** `verification.id_accepted_documents` at the caller's region. */
        acceptedDocuments: z.array(IdDocumentTypeSchema),
      })
      .strict(),
  })
  .strict();
export type MyVerification = z.infer<typeof MyVerificationSchema>;

/** A signed, short-lived view of an evidence image — reviewers only. */
export const VerificationEvidenceImageSchema = z
  .object({
    mediaId: IdSchema,
    url: z.string().min(1),
  })
  .strict();
export type VerificationEvidenceImage = z.infer<typeof VerificationEvidenceImageSchema>;

/** One attempt, as the review console sees it. */
export const AdminPersonVerificationSchema = z
  .object({
    id: IdSchema,
    userId: IdSchema,
    kind: PersonVerificationKindSchema,
    status: PersonVerificationStatusSchema,
    provider: z.string(),
    compareScore: z.number().min(0).max(1).nullable(),
    underageSuspected: z.boolean(),
    signals: z.array(z.string()),
    documentType: IdDocumentTypeSchema.nullable(),
    documentCountry: CountryCodeSchema.nullable(),
    rejectionCode: VerificationRejectionCodeSchema.nullable(),
    note: z.string().nullable(),
    decidedBy: IdSchema.nullable(),
    decidedAt: IsoDateTimeSchema.nullable(),
    caseId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminPersonVerification = z.infer<typeof AdminPersonVerificationSchema>;

export const AdminPersonVerificationDetailSchema = z
  .object({
    attempt: AdminPersonVerificationSchema,
    /** The selfie. `null` for an ID attempt, whose images stay at the provider. */
    selfie: VerificationEvidenceImageSchema.nullable(),
    /** The profile's own photos, to compare against. */
    profilePhotos: z.array(VerificationEvidenceImageSchema),
  })
  .strict();
export type AdminPersonVerificationDetail = z.infer<typeof AdminPersonVerificationDetailSchema>;

/**
 * `GET /admin/verification/attempts` — one page of the queue, and how many
 * attempts are open per status (the console's header). P74 names the shape
 * so the console parses what the API answers rather than casting it.
 */
export const AdminPersonVerificationPageSchema = z
  .object({
    items: z.array(AdminPersonVerificationSchema),
    total: z.int().nonnegative(),
    open: z.partialRecord(PersonVerificationStatusSchema, z.int().nonnegative()),
  })
  .strict();
export type AdminPersonVerificationPage = z.infer<typeof AdminPersonVerificationPageSchema>;

/** `GET /admin/verification/users/:userId` — every attempt of one account, newest first. */
export const AdminUserVerificationsSchema = z
  .object({ items: z.array(AdminPersonVerificationSchema) })
  .strict();
export type AdminUserVerifications = z.infer<typeof AdminUserVerificationsSchema>;

export const PersonVerificationDecisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve'), reason: AdminReasonSchema }).strict(),
  z
    .object({
      decision: z.literal('reject'),
      rejectionCode: VerificationRejectionCodeSchema,
      reason: AdminReasonSchema,
    })
    .strict(),
]);
export type PersonVerificationDecision = z.infer<typeof PersonVerificationDecisionSchema>;

/** Risk-triggered re-verification: the badge comes off and the person is asked again. */
export const ReverificationRequestSchema = z
  .object({
    kind: PersonVerificationKindSchema,
    reason: AdminReasonSchema,
  })
  .strict();
export type ReverificationRequest = z.infer<typeof ReverificationRequestSchema>;

/**
 * Where every verification notice lands: the person's own verification
 * screen (web and phone, TASK-072/073). One constant so the copy in `apps/api`
 * and the two clients' routes cannot spell it differently — the
 * `LIKED_YOU_DEEP_LINK` arrangement.
 */
export const VERIFICATION_DEEP_LINK = '/settings/verification';
