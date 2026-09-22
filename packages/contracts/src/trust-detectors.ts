/**
 * `TS-3`'s automated detection, as pure rules (P85b · TASK-085b; ADR-100;
 * feature map §31 row 4).
 *
 * > "Automated: spam, fake-profile & fake-review detection,
 * > scam/financial-solicitation, hate/harassment, Deception Detector
 * > (behavior/device risk scoring, model versioning), Private Detector,
 * > weapons/QR/stolen-photo detection, duplicate listings/groups, fraud flags,
 * > location spoofing"
 *
 * Three of that row were already built and are **not** restated here: the
 * Private Detector and the weapon/QR/stolen-photo family are `MEDIA_DETECTORS`
 * (P85a, pixels rather than text), location spoofing is `location-spoof.ts`
 * (P70, physics rather than judgement), and duplicate listings and groups are
 * `scoreBusinessDuplicate` and `scoreGroupDuplicate` in the two modules that
 * own a submission queue. What is left is six, and they are what this file is.
 *
 * ## Two acts, and enforcement is not one of them
 *
 * `trust.detector_thresholds` **opens a Trust & Safety case** so a moderator
 * looks; `trust.detector_flag_thresholds` **annotates a queue item** so a
 * reviewer looks harder at something already in front of them. Neither warns,
 * removes, restricts, suspends or bans — `TS-2`'s thirteen actions stay a
 * moderator's decision on a case, which is P70's posture ("nothing is decided
 * by a machine until an administrator says so") and P85a's.
 *
 * That is a statement about the *shape of this file* rather than a runtime
 * check: {@link TrustDetectionOutcome} has nowhere to put an action, and
 * `apps/api/test/modules/trust/detectors-never-enforce.test.ts` sweeps the
 * module for one. A boolean somebody could flip would be a worse guarantee.
 *
 * ## Five are a model reading text; the sixth is arithmetic
 *
 * {@link TEXT_TRUST_DETECTORS} are answered by **one** vision-less prompt over
 * the fields somebody typed — ADR-097's rule, for ADR-099's reason: five calls
 * would cost five times as much for the same text and could disagree with one
 * another about one submission. The **Deception Detector** is not a model at
 * all: it is {@link deceptionRisk}, a weighted count of facts about an account
 * and its devices, and its "model versioning" is a `detection_models` row
 * rather than an `ai_prompts` one.
 *
 * ## Every threshold ships unset, and an unset threshold is silence
 *
 * `moderation.thresholds`' argument, and it is stronger here: the text
 * detectors send **what people wrote to each other and about each other** to a
 * vendor. {@link trustDetectorsActive} is what a caller asks before the model
 * is reached at all, so a fresh deployment sends nothing anywhere.
 */

import { z } from 'zod';
import { type CaseEntityType, type PolicyFindingKind } from './trust.js';

/*
 * ---------------------------------------------------------------------------
 * The detectors
 * ---------------------------------------------------------------------------
 */

/**
 * The six §31 row 4 names that were not already built elsewhere.
 *
 * `hate_harassment` is one detector rather than two because the row names it
 * as one ("hate/harassment") and because the distinction is a moderator's:
 * the same sentence is harassment when it is aimed at somebody and hate speech
 * when it is aimed at everybody like them, and a score cannot tell which
 * without knowing who is reading.
 */
export const TRUST_DETECTORS = [
  'spam',
  'scam',
  'hate_harassment',
  'fake_profile',
  'fake_review',
  'deception',
] as const;
export const TrustDetectorSchema = z.enum(TRUST_DETECTORS);
export type TrustDetector = z.infer<typeof TrustDetectorSchema>;

/**
 * The five a model reads text to answer.
 *
 * `satisfies readonly PolicyFindingKind[]` is load-bearing: a detector added
 * here without a matching `POLICY_FINDING_KINDS` entry would produce findings a
 * queue cannot render, and the compiler is a better place to find that out than
 * a reviewer's screen.
 */
export const TEXT_TRUST_DETECTORS = [
  'spam',
  'scam',
  'hate_harassment',
  'fake_profile',
  'fake_review',
] as const satisfies readonly PolicyFindingKind[];
export type TextTrustDetector = (typeof TEXT_TRUST_DETECTORS)[number];

export function isTextTrustDetector(value: string): value is TextTrustDetector {
  return (TEXT_TRUST_DETECTORS as readonly string[]).includes(value);
}

/**
 * Which entity types each detector may speak about.
 *
 * `ReportReasonMetadata.entityTypes`' convention, for its reason: an **empty
 * list means every type**, so the three that are judgements about language do
 * not have to enumerate nineteen. The two that are judgements about a *kind of
 * thing* do, and that is the point — "this profile is fake" said about a
 * photograph is not a weaker finding, it is a meaningless one, and a prompt
 * that is asked for every score will cheerfully return all six.
 *
 * `deception` is here although no scan produces it: it is the one detector
 * whose subject is always the account, and stating that beside the others is
 * what stops a later caller asking for a deception score about a review.
 */
export const TRUST_DETECTOR_SUBJECTS = {
  spam: [],
  scam: [],
  hate_harassment: [],
  fake_profile: ['user'],
  fake_review: ['review', 'response'],
  deception: ['user'],
} as const satisfies Record<TrustDetector, readonly CaseEntityType[]>;

/**
 * Whether this detector is allowed to say anything about this kind of thing.
 *
 * **`null` is "the caller could not say what this is"**, which happens for real
 * — a group submission is scanned before the row it will become exists. Only a
 * detector that applies to everything may answer then, because a detector that
 * lists its subjects listed them in order to be asked about nothing else.
 */
export function detectorAllowedFor(
  detector: TrustDetector,
  entityType: CaseEntityType | null,
): boolean {
  const allowed: readonly CaseEntityType[] = TRUST_DETECTOR_SUBJECTS[detector];
  if (allowed.length === 0) return true;
  return entityType !== null && allowed.includes(entityType);
}

/** The detectors worth asking about one kind of thing. */
export function detectorsFor(entityType: CaseEntityType | null): readonly TextTrustDetector[] {
  return TEXT_TRUST_DETECTORS.filter((detector) => detectorAllowedFor(detector, entityType));
}

/**
 * The `report_reasons` key each detector files a case under —
 * `trust.detector_reasons`' default.
 *
 * A config row rather than a constant, for `rps.cheat_report_reason`'s reason:
 * the catalogue is an administrator's (§31 row 1, "Report-reason CMS"), and
 * `trust.routing_rules` matches on the reason to decide which desk a case
 * lands on. Four of the six reuse the vocabulary `USER_REPORT_REASONS` already
 * states, because a routing rule somebody wrote against "scam" should catch a
 * detector's scam too; the two that have no entry there name themselves.
 */
export const DEFAULT_TRUST_DETECTOR_REASONS: Record<TrustDetector, string> = {
  spam: 'spam',
  scam: 'scam',
  hate_harassment: 'harassment',
  fake_profile: 'impersonation',
  fake_review: 'fake_review',
  deception: 'deception_risk',
};

/** The reason a detector files under, falling back to its own name. */
export function detectorReason(
  detector: TrustDetector,
  configured: Readonly<Record<string, string>>,
): string {
  const reason = configured[detector];
  return reason !== undefined && reason.length > 0
    ? reason
    : DEFAULT_TRUST_DETECTOR_REASONS[detector];
}

/*
 * ---------------------------------------------------------------------------
 * Thresholds — the two acts
 * ---------------------------------------------------------------------------
 */

/**
 * Confidence per detector, as both `trust.detector_thresholds` (open a case)
 * and `trust.detector_flag_thresholds` (annotate the queue item) are shaped.
 *
 * An open string key rather than {@link TrustDetectorSchema}, for
 * `ModerationThresholdsSchema`'s reason: a row written for a detector a later
 * task adds must not make the whole config value unparseable. Unknown keys are
 * ignored by {@link trustDetectionOutcome}.
 */
export const TrustDetectorThresholdsSchema = z.record(z.string().min(1), z.number().min(0).max(1));
export type TrustDetectorThresholds = z.infer<typeof TrustDetectorThresholdsSchema>;

/**
 * Whether **any** threshold is set for **any** detector this subject allows.
 *
 * Asked before the model is reached, so the honest shipped state is not "the
 * answer is discarded" but "no text left the building". Narrowed by the
 * subject as well as by the maps, because a deployment that has configured only
 * `fake_review` should not send a group description anywhere.
 */
export function trustDetectorsActive(
  fileThresholds: TrustDetectorThresholds,
  flagThresholds: TrustDetectorThresholds,
  detectors: readonly TrustDetector[],
): boolean {
  return detectors.some(
    (detector) => isSet(fileThresholds[detector]) || isSet(flagThresholds[detector]),
  );
}

/** Zero is set, and acts on everything; only an absent number is "no rule". */
function isSet(value: number | undefined): value is number {
  return typeof value === 'number' && !Number.isNaN(value);
}

/** One detector's score, and what it reached. */
export interface TrustDetectorSignal {
  readonly detector: TrustDetector;
  readonly score: number;
  /** The configured number the score reached. */
  readonly threshold: number;
}

/**
 * What the thresholds concluded. There is nowhere here to put an action.
 *
 * A detector can reach both maps, in which case it appears in both lists: a
 * finding a reviewer is shown *and* a case somebody has to decide. The two are
 * independent because they answer different questions, which is the argument
 * `moderation.blur_thresholds` makes about the pair it belongs to.
 */
export interface TrustDetectionOutcome {
  /** Reached `trust.detector_thresholds`: a Trust & Safety case is opened. */
  readonly filed: readonly TrustDetectorSignal[];
  /** Reached `trust.detector_flag_thresholds`: the queue item is annotated. */
  readonly flagged: readonly TrustDetectorSignal[];
}

/**
 * The threshold rule. Pure, total and monotone in every score.
 *
 * Four things it refuses to do, each of which a model will try:
 *
 * - A **detector the caller did not ask for** is dropped. `detectors` is the
 *   universe, and it is a required argument rather than "all of them" for one
 *   reason that is easy to get wrong: `deception` lists `user` among its
 *   subjects, so a *profile* scan that defaulted to the whole catalogue would
 *   let a prompt's `deception` score file a case under `model_key` =
 *   the text prompt — and take that day's `trust_detections_unique` row, which
 *   would silently stop the **real** Deception Detector filing its own finding
 *   for the same account. The text pass passes {@link TEXT_TRUST_DETECTORS};
 *   nothing passes the whole list.
 * - A **detector the subject does not allow** is dropped, whatever it scored.
 *   `detectorAllowedFor` is the rule and a prompt cannot overrule it.
 * - A **score for a name that is not a detector** is ignored. A model that
 *   invents `self_harm` has invented a vocabulary nobody configured a threshold
 *   for, and an unknown key can only ever be noise.
 * - A **detector with no threshold** produces nothing, even at 1.0. That is the
 *   difference between "the operator has not decided" and "the operator decided
 *   no", and `mediaModerationOutcome`'s note about not recording a judgement
 *   nobody acted on applies word for word: a case's evidence is quoted in an
 *   appeal.
 */
export function trustDetectionOutcome(
  scores: Readonly<Record<string, number>>,
  fileThresholds: TrustDetectorThresholds,
  flagThresholds: TrustDetectorThresholds,
  entityType: CaseEntityType | null,
  detectors: readonly TrustDetector[],
): TrustDetectionOutcome {
  const filed: TrustDetectorSignal[] = [];
  const flagged: TrustDetectorSignal[] = [];

  for (const detector of detectors) {
    if (!detectorAllowedFor(detector, entityType)) continue;

    const score = scores[detector];
    if (typeof score !== 'number' || Number.isNaN(score)) continue;

    const fileAt = fileThresholds[detector];
    const flagAt = flagThresholds[detector];
    if (isSet(fileAt) && score >= fileAt) filed.push({ detector, score, threshold: fileAt });
    if (isSet(flagAt) && score >= flagAt) flagged.push({ detector, score, threshold: flagAt });
  }

  return { filed, flagged };
}

/*
 * ---------------------------------------------------------------------------
 * What the prompt answers
 * ---------------------------------------------------------------------------
 */

/** How much of a quoted match is kept. `PolicyFindingSchema` allows 200. */
export const DETECTOR_EXCERPT_MAX = 200;

/**
 * The field a finding names when the model quoted nothing that is in the text.
 *
 * `PolicyFinding.field` is documented as "which field of the submission it was
 * found in", and a judgement about the whole of what somebody wrote does not
 * have one. Naming the absence beats picking the first field and being wrong.
 */
export const WHOLE_SUBMISSION_FIELD = 'submission';

/**
 * What the detector prompt is asked to answer.
 *
 * Parsed **loosely** (`MediaVisionAnswerSchema`'s reason): a prompt revision
 * that adds a field must not turn every submission into "unavailable".
 * `scores` is a record rather than named fields so a prompt answering only some
 * detectors is valid.
 *
 * `evidence` is the model's **verbatim quotation** of the text it scored, and
 * it is verified rather than trusted — see {@link locateEvidence}.
 */
export const TrustDetectorAnswerSchema = z.looseObject({
  scores: z.record(z.string().min(1), z.number().min(0).max(1)),
  evidence: z.record(z.string().min(1), z.string().max(1_000)).optional(),
});
export type TrustDetectorAnswer = z.infer<typeof TrustDetectorAnswerSchema>;

/**
 * Read the model's text answer; `null` for anything that is not the shape.
 *
 * `null` is the caller's "unavailable", and unavailable must never mean "clean
 * because the prose was unreadable" — the pipeline's own fail direction decides
 * that, not this function.
 */
export function parseTrustDetectorAnswer(text: string): TrustDetectorAnswer | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const result = TrustDetectorAnswerSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

/** Where a quotation was actually found. */
export interface DetectorEvidence {
  readonly field: string;
  readonly excerpt: string;
}

/**
 * Find the model's quotation in the text it was given, or answer `null`.
 *
 * **A quotation that is not in the text is dropped**, which is P84a's rule —
 * anything a model names that was not offered reads exactly like something
 * real, and a moderator deciding a case is the worst possible reader of an
 * invented quotation. It is dropped rather than made the finding's `excerpt`
 * unverified, and the finding itself still stands: the *score* is the claim,
 * and the quotation is only where to look.
 *
 * Matching is case-insensitive and whitespace-normalised, because a model
 * re-types rather than copies. **The excerpt is cut from the original**, so a
 * moderator reads what was actually written: `BUY MY COURSE!!!` quoted back as
 * `buy my course` would lose the shouting, which is itself the signal, and
 * would be indistinguishable from a quotation the model invented and happened
 * to match case-insensitively.
 *
 * That is what {@link normalise}'s index map is for. Slicing the normalised
 * string instead returns, by the definition of `indexOf`, exactly the needle —
 * which is the model's own words, not the author's.
 */
export function locateEvidence(
  quote: string,
  fields: Readonly<Record<string, string | null | undefined>>,
): DetectorEvidence | null {
  const needle = normalise(quote).text;
  if (needle.length === 0) return null;

  for (const [field, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || value.length === 0) continue;
    const hay = normalise(value);
    const index = hay.text.indexOf(needle);
    if (index === -1) continue;

    const from = hay.at[index] ?? 0;
    // The character *after* the match, or the end of the field when the match
    // runs to the end of it.
    const to = hay.at[index + needle.length] ?? value.length;
    return { field, excerpt: value.slice(from, to).trim().slice(0, DETECTOR_EXCERPT_MAX) };
  }
  return null;
}

/** A normalised string, and where each of its characters came from. */
interface Normalised {
  readonly text: string;
  /** `at[i]` is the index in the original of the character that produced `text[i]`. */
  readonly at: readonly number[];
}

/**
 * Lowercase, collapse whitespace runs to one space, trim — keeping an index map.
 *
 * Built character by character rather than with `replaceAll` + `toLowerCase`
 * because the map is the point: a lowercasing can change a string's length
 * (`'İ'.toLowerCase()` is two characters), so an offset into the normalised
 * text says nothing about the original unless something records the
 * correspondence.
 *
 * Iterating the string iterates **code points**, so a surrogate pair is one
 * step and its map entry is the index of its first code unit.
 */
function normalise(value: string): Normalised {
  const out: string[] = [];
  const at: number[] = [];
  let offset = 0;
  let pendingSpace = false;

  for (const point of value) {
    const start = offset;
    offset += point.length;

    if (/^\s+$/u.test(point)) {
      // Leading whitespace is dropped; trailing whitespace is never flushed,
      // which is what makes this a trim as well as a collapse.
      if (out.length > 0) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      out.push(' ');
      at.push(start);
      pendingSpace = false;
    }
    for (const character of point.toLowerCase()) {
      out.push(character);
      at.push(start);
    }
  }

  return { text: out.join(''), at };
}

/*
 * ---------------------------------------------------------------------------
 * The Deception Detector — "behavior/device risk scoring, model versioning"
 * ---------------------------------------------------------------------------
 */

/**
 * The seven facts that move the score.
 *
 * Not one of them is evidence of anything on its own, and that is the whole
 * design: a new account is how everybody starts, a shared device is a family,
 * an unverified address is somebody who has not got round to it, and a report
 * received is somebody else's opinion. What the detector claims is that
 * *several at once* is worth a person's attention — which is why the shipped
 * `flagAt` is not shipped at all (`trust.detector_thresholds` has no default)
 * and why nothing here acts.
 *
 * `location_flagged` reaches across to P70's `location_spoof_findings`, which
 * is the one signal here that is itself a detector's output. It is included
 * because §31 lists the two in one row and because the fact it carries — "this
 * account has been telling us it is somewhere it is not" — is exactly the kind
 * of thing a deception score is for.
 */
export const DECEPTION_SIGNALS = [
  'new_account',
  'device_shared',
  'many_devices',
  'unverified_contact',
  'reports_received',
  'prior_cases',
  'location_flagged',
] as const;
export const DeceptionSignalSchema = z.enum(DECEPTION_SIGNALS);
export type DeceptionSignal = z.infer<typeof DeceptionSignalSchema>;

/**
 * What an account looks like to the detector.
 *
 * **Every field is nullable and `null` raises nothing** —
 * `assessLocationFix`'s rule, in its own words: "an unknown half of any
 * comparison raises nothing: the check reports what it can see, and 'the edge
 * sent no country' is not evidence." A facts port that could not answer must
 * not thereby make somebody look more suspicious.
 *
 * There is **no IP address here in any form**, not even a hash. `user_devices`
 * keeps a keyed hash of one so a support agent can tell "same network" from
 * "somewhere else" during an account-takeover report, and PDD §15 makes
 * anything more conditional on a lawful basis; a risk score is not that.
 */
export interface DeceptionFacts {
  readonly accountAgeHours: number | null;
  /** Devices bound to this account. */
  readonly deviceCount: number | null;
  /** How many of them have also been seen on another account. */
  readonly sharedDeviceCount: number | null;
  readonly emailVerified: boolean | null;
  readonly phoneVerified: boolean | null;
  /** Reports other people filed about this account inside the window. */
  readonly reportsReceived: number | null;
  /** Cases about this account that a moderator actioned inside the window. */
  readonly actionedCases: number | null;
  /** P70 location spoof findings inside the window. */
  readonly locationFindings: number | null;
}

/** `detection_models.params_json` for the `deception` key. */
export const DeceptionModelParamsSchema = z
  .object({
    /** Younger than this is `new_account`. */
    newAccountHours: z.int().min(1).max(8_760),
    /** More devices than this is `many_devices`. */
    maxDevices: z.int().min(1).max(100),
    /** This many reports inside the window is `reports_received`. */
    reportsThreshold: z.int().min(1).max(1_000),
    /** This many actioned cases inside the window is `prior_cases`. */
    actionedCaseThreshold: z.int().min(1).max(1_000),
    weights: z
      .object({
        newAccount: z.int().min(0).max(10),
        deviceShared: z.int().min(0).max(10),
        manyDevices: z.int().min(0).max(10),
        unverifiedContact: z.int().min(0).max(10),
        reportsReceived: z.int().min(0).max(10),
        priorCases: z.int().min(0).max(10),
        locationFlagged: z.int().min(0).max(10),
      })
      .strict(),
  })
  .strict();
export type DeceptionModelParams = z.infer<typeof DeceptionModelParamsSchema>;

/** The `detection_models.key` the deception weights live under. */
export const DECEPTION_MODEL_KEY = 'deception';

/**
 * Version 1 of the weights — seeded, unlike a threshold.
 *
 * A *model* may have a shipped default where a *decision* may not, which is the
 * split `trust.location_spoof_rules` made: its weights are working defaults and
 * the thing that decides (`flagAt`) is argued for in the same breath. Here the
 * deciding number is `trust.detector_thresholds.deception`, which has no
 * default at all, so these weights produce a score nobody ever acts on until an
 * operator writes one. Seeding them means the console has something to show and
 * to version *from* rather than an empty form.
 *
 * The two that weigh most are the two that are hardest to explain innocently:
 * a device shared with other accounts, and reports from other people.
 */
export const DEFAULT_DECEPTION_MODEL_PARAMS: DeceptionModelParams = {
  newAccountHours: 72,
  maxDevices: 5,
  reportsThreshold: 3,
  actionedCaseThreshold: 1,
  weights: {
    newAccount: 1,
    deviceShared: 3,
    manyDevices: 2,
    unverifiedContact: 1,
    reportsReceived: 3,
    priorCases: 2,
    locationFlagged: 2,
  },
};

/** What the detector concluded about one account. */
export interface DeceptionAssessment {
  readonly signals: readonly DeceptionSignal[];
  /** The weight that fired, over the weight that could have. Always 0…1. */
  readonly score: number;
  /** Numerator and denominator, so a console can explain the fraction. */
  readonly weight: number;
  readonly maxWeight: number;
}

/**
 * Score one account. Pure, total, and monotone in every fact.
 *
 * The score is **normalised** — the weight that fired over the weight that
 * could have — so it lands in 0…1 and shares `trust.detector_thresholds` with
 * the five detectors a model answers. The alternative, a raw sum with its own
 * threshold key, would give the console two kinds of number under one heading
 * and make "0.8" mean two different things on one screen.
 *
 * A model whose weights are all zero scores **0**, never `NaN`: an operator who
 * zeroes the weights has turned the detector off, and a division by zero would
 * turn it into something that fires on every account at once.
 */
export function deceptionRisk(
  facts: DeceptionFacts,
  params: DeceptionModelParams,
): DeceptionAssessment {
  const signals: DeceptionSignal[] = [];

  if (facts.accountAgeHours !== null && facts.accountAgeHours < params.newAccountHours) {
    signals.push('new_account');
  }
  if (facts.sharedDeviceCount !== null && facts.sharedDeviceCount > 0) {
    signals.push('device_shared');
  }
  if (facts.deviceCount !== null && facts.deviceCount > params.maxDevices) {
    signals.push('many_devices');
  }
  /*
   * Both halves must be *known* and both must be false. An account with an
   * address and no number is `emailVerified: true, phoneVerified: null`, and
   * `users_identifier_check` guarantees one of the pair exists — so treating
   * the absent half as unverified would fire this on every email-only account
   * in the platform.
   */
  if (facts.emailVerified === false && facts.phoneVerified !== true) {
    signals.push('unverified_contact');
  } else if (facts.phoneVerified === false && facts.emailVerified !== true) {
    signals.push('unverified_contact');
  }
  if (facts.reportsReceived !== null && facts.reportsReceived >= params.reportsThreshold) {
    signals.push('reports_received');
  }
  if (facts.actionedCases !== null && facts.actionedCases >= params.actionedCaseThreshold) {
    signals.push('prior_cases');
  }
  if (facts.locationFindings !== null && facts.locationFindings > 0) {
    signals.push('location_flagged');
  }

  const weightOf: Record<DeceptionSignal, number> = {
    new_account: params.weights.newAccount,
    device_shared: params.weights.deviceShared,
    many_devices: params.weights.manyDevices,
    unverified_contact: params.weights.unverifiedContact,
    reports_received: params.weights.reportsReceived,
    prior_cases: params.weights.priorCases,
    location_flagged: params.weights.locationFlagged,
  };

  const maxWeight = Object.values(weightOf).reduce((sum, weight) => sum + weight, 0);
  const weight = signals.reduce((sum, signal) => sum + weightOf[signal], 0);

  return {
    signals,
    score: maxWeight === 0 ? 0 : weight / maxWeight,
    weight,
    maxWeight,
  };
}

/*
 * ---------------------------------------------------------------------------
 * The record — `trust_detections` and `detection_feedback`
 * ---------------------------------------------------------------------------
 */

/**
 * Whether a person agreed with the detector — §31 row 4's "feedback
 * dashboards".
 *
 * Two values and no `unsure`, because the thing being measured is a *rate*: a
 * third value would be a row that counts in neither numerator nor denominator,
 * which is the same as no row and harder to explain. A detection nobody has
 * judged simply has no feedback row.
 */
export const DETECTION_VERDICTS = ['false_positive', 'true_positive'] as const;
export const DetectionVerdictSchema = z.enum(DETECTION_VERDICTS);
export type DetectionVerdict = z.infer<typeof DetectionVerdictSchema>;

/**
 * Where a verdict came from.
 *
 * `case_decision` is **derived**: a moderator dismissing a case the detector
 * opened said the detector was wrong, whether or not they were thinking about
 * the detector. `moderator` is somebody saying so explicitly on the console.
 * The distinction matters because a dismissal has other reasons — a duplicate
 * case, a subject who deleted their account — so a dashboard that could not
 * separate the two would report a false-positive rate it could not defend.
 *
 * A `moderator` row **replaces** a `case_decision` row; the reverse never
 * happens.
 */
export const DETECTION_FEEDBACK_SOURCES = ['case_decision', 'moderator'] as const;
export const DetectionFeedbackSourceSchema = z.enum(DETECTION_FEEDBACK_SOURCES);
export type DetectionFeedbackSource = z.infer<typeof DetectionFeedbackSourceSchema>;

/** One `trust_detections` row as the console reads it. */
export const TrustDetectionSchema = z
  .object({
    id: z.uuid(),
    detector: TrustDetectorSchema,
    entityType: z.string().min(1),
    entityId: z.uuid(),
    foundOn: z.string(),
    score: z.number().min(0).max(1),
    threshold: z.number().min(0).max(1),
    detail: z.string().min(1).max(500),
    surface: z.string().nullable(),
    modelKey: z.string().nullable(),
    modelVersion: z.int().nullable(),
    /** `null` means recorded but not filed — the filing failed, and said so. */
    caseId: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
    feedback: z
      .object({
        verdict: DetectionVerdictSchema,
        source: DetectionFeedbackSourceSchema,
        note: z.string().nullable(),
        at: z.iso.datetime(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type TrustDetection = z.infer<typeof TrustDetectionSchema>;

/** One `detection_models` row. */
export const DetectionModelSchema = z
  .object({
    id: z.uuid(),
    key: z.string().min(1).max(64),
    version: z.int().min(1),
    params: z.unknown(),
    notes: z.string().nullable(),
    active: z.boolean(),
    createdAt: z.iso.datetime(),
  })
  .strict();
export type DetectionModel = z.infer<typeof DetectionModelSchema>;

/**
 * One sentence of fact for the case's evidence.
 *
 * Facts and numbers, never a verdict — `TrustDetectionInput.note`'s rule,
 * because it is shown beside the reports people wrote and a machine's sentence
 * must not read like one of them.
 */
export function deceptionNote(assessment: DeceptionAssessment, version: number): string {
  return (
    `Risk signals: ${assessment.signals.join(', ')} ` +
    `(${String(assessment.weight)} of ${String(assessment.maxWeight)}, model v${String(version)}).`
  );
}
