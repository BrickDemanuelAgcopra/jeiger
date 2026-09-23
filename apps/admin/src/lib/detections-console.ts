/**
 * The automated-detection console's vocabulary, as data (`TS-3`, feature map
 * §31 row 4, §40 · P85e · TASK-085e).
 *
 * Here rather than in `lib/server/trust.ts` for the reason `ai-consoles.ts`
 * gives: that module is `server-only`, and a rule nothing can import is a rule
 * nothing can test. Everything below is pure, so `test/unit/detections-console.
 * test.ts` reads it directly — including the sweep that holds the detector list
 * to the shipped catalogue rather than to a copy of it.
 *
 * ## Why the three readers narrow rather than refuse
 *
 * A hand-edited query parameter resolves to "no filter", never to an error
 * page: `windowFrom`'s posture on the usage window and `toStatus`' on the Q&A
 * queue. A console is a place people paste URLs to each other, and a typo that
 * answers "no such filter" teaches an operator that the console is broken,
 * while one that answers the unfiltered list teaches them nothing and costs
 * nothing.
 *
 * ## Why {@link detectionsHref} exists at all
 *
 * A Server Action on this screen has to send the operator **back to the page
 * they were looking at** — and, because that page is the one they are already
 * on, the action has to expire the router's cache entry for it first. Neither
 * half works alone, which the e2e established by failing on a verdict that had
 * reached the database while the tally beside it still read "not judged"
 * (`detections.actions.ts` has the whole finding).
 *
 * The href is rebuilt from the three closed lists and never from a path the
 * form supplied, which is what keeps that redirect from being an open one.
 */

import {
  DECEPTION_MODEL_KEY,
  DETECTION_VERDICTS,
  DetectionVerdictSchema,
  TRUST_DETECTORS,
  TrustDetectorSchema,
  type DetectionVerdict,
  type TrustDetector,
} from '@jeiger/contracts';

/** The console's own path, and the only place a redirect from it may land. */
export const DETECTIONS_PATH = '/trust-safety/spam-fraud-deception';

/** The window a dashboard covers when nobody has chosen one. */
export const DETECTION_WINDOW_DAYS = 30;
export const DETECTION_PAGE_SIZE = 25;

export interface DetectionFilters {
  readonly detector: TrustDetector | undefined;
  readonly filed: boolean | undefined;
  readonly verdict: DetectionVerdict | undefined;
}

/** A detector name from the address bar, or `undefined`. */
export function toDetector(value: unknown): TrustDetector | undefined {
  const parsed = TrustDetectorSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function toVerdict(value: unknown): DetectionVerdict | undefined {
  const parsed = DetectionVerdictSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * `?filed=true` / `?filed=false`, and nothing else.
 *
 * Tri-state rather than a boolean, because the third state is the interesting
 * one: `filed=false` is "recorded and no case opened", which is either a score
 * that only reached the flag threshold or a filing that failed and said so.
 * Collapsing that into "not true" would hide the second.
 */
export function toFiled(value: unknown): boolean | undefined {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

/** Every filter in the address bar, narrowed to the catalogues. */
export function filtersFrom(query: Readonly<Record<string, unknown>>): DetectionFilters {
  return {
    detector: toDetector(query['detector']),
    filed: toFiled(query['filed']),
    verdict: toVerdict(query['verdict']),
  };
}

/**
 * The console's URL for a set of filters.
 *
 * An absent filter is an absent parameter rather than an empty one, so the
 * unfiltered console is `/trust-safety/spam-fraud-deception` and not a path
 * with three `=` in it — which matters because this is what a redirect lands
 * on and what an operator copies out of the address bar.
 */
export function detectionsHref(filters: Partial<DetectionFilters> = {}): string {
  const params = new URLSearchParams();
  if (filters.detector !== undefined) params.set('detector', filters.detector);
  if (filters.filed !== undefined) params.set('filed', String(filters.filed));
  if (filters.verdict !== undefined) params.set('verdict', filters.verdict);
  const query = params.toString();
  return query.length === 0 ? DETECTIONS_PATH : `${DETECTIONS_PATH}?${query}`;
}

/**
 * How each detector is labelled, and what it is asked about.
 *
 * Written here rather than taken from the catalogue's key, because
 * `hate_harassment` is not a word and a console is read by people who did not
 * write the catalogue. The sweep in the unit test holds this table to
 * `TRUST_DETECTORS` in both directions, so a seventh detector fails the build
 * here rather than rendering a row labelled with its own key.
 */
export const DETECTOR_LABELS = {
  spam: 'Spam',
  scam: 'Scam or financial solicitation',
  hate_harassment: 'Hate or harassment',
  fake_profile: 'Fake profile',
  fake_review: 'Fake review',
  deception: 'Deception',
} as const satisfies Readonly<Record<TrustDetector, string>>;

export { DECEPTION_MODEL_KEY, DETECTION_VERDICTS, TRUST_DETECTORS };
export type { DetectionVerdict, TrustDetector };

/** How a verdict reads on a screen. The catalogue's two values and no third. */
export const VERDICT_LABELS = {
  false_positive: 'Wrong',
  true_positive: 'Right',
} as const satisfies Readonly<Record<DetectionVerdict, string>>;
