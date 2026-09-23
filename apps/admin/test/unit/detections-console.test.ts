/**
 * The automated-detection console's vocabulary, swept against the shipped
 * catalogue (`TS-3`, feature map §31 row 4, §40 · P85e · TASK-085e).
 *
 * `satisfies` already makes a misspelt detector a compile error. What it cannot
 * catch is the thing `dating-consoles.test.ts` and `ai-consoles.test.ts` exist
 * for: a **seventh** detector added to `@jeiger/contracts` and not to the label
 * table, which compiles and renders a row headed `hate_harassment`. The sweep
 * below is in both directions, so that fails here instead.
 *
 * The three readers are the other half. Each narrows a hand-edited query
 * parameter to "no filter" rather than to an error, which is the console's
 * posture everywhere (`windowFrom`, `toStatus`) and worth pinning because the
 * failure it prevents is invisible: a typo that 400s teaches an operator the
 * console is broken.
 */

import { describe, expect, it } from 'vitest';
import { DETECTION_VERDICTS, TRUST_DETECTORS } from '@jeiger/contracts';

import {
  DECEPTION_MODEL_KEY,
  DETECTIONS_PATH,
  DETECTOR_LABELS,
  VERDICT_LABELS,
  detectionsHref,
  filtersFrom,
  toDetector,
  toFiled,
  toVerdict,
} from '@/lib/detections-console';

describe('the detector catalogue, as this console names it', () => {
  it('labels every shipped detector, and no detector it has invented', () => {
    expect(Object.keys(DETECTOR_LABELS).toSorted()).toEqual([...TRUST_DETECTORS].toSorted());
  });

  it('gives no two detectors the same label', () => {
    const labels = Object.values(DETECTOR_LABELS);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('never labels a detector with its own key', () => {
    /*
     * The point of the table. `hate_harassment` is not a word, and a console is
     * read by people who did not write the catalogue — so a label that is just
     * the key means somebody added a row and did not finish.
     */
    for (const [key, label] of Object.entries(DETECTOR_LABELS)) {
      expect(label, `${key} is labelled with its own key`).not.toBe(key);
    }
  });

  it('labels both verdicts and no third', () => {
    expect(Object.keys(VERDICT_LABELS).toSorted()).toEqual([...DETECTION_VERDICTS].toSorted());
  });

  it('names a versioned model that is also a detector', () => {
    /*
     * The one form this console offers is the Deception Detector's weights.
     * Every other detector is a prompt's answer and is versioned in
     * `ai_prompts`; this one is a weighted sum, so its parameters are a
     * `detection_models` row.
     *
     * The page reads `DECEPTION_MODEL_KEY` rather than a literal, so the only
     * thing left to assert is that the two catalogues agree — a model key that
     * stopped being a detector would render a form beside a tally that never
     * mentions it.
     */
    expect(TRUST_DETECTORS).toContain(DECEPTION_MODEL_KEY);
    expect(DETECTOR_LABELS).toHaveProperty(DECEPTION_MODEL_KEY);
  });
});

describe('reading a filter out of the address bar', () => {
  it('accepts every catalogued detector', () => {
    for (const detector of TRUST_DETECTORS) {
      expect(toDetector(detector)).toBe(detector);
    }
  });

  it('narrows anything else to no filter', () => {
    for (const value of ['', 'nope', 'SPAM', 0, null, undefined, {}, ['spam']]) {
      expect(toDetector(value)).toBeUndefined();
    }
  });

  it('reads a verdict, and narrows anything else', () => {
    expect(toVerdict('false_positive')).toBe('false_positive');
    expect(toVerdict('true_positive')).toBe('true_positive');
    expect(toVerdict('unsure')).toBeUndefined();
    expect(toVerdict(undefined)).toBeUndefined();
  });

  it('reads `filed` as three states, not two', () => {
    /*
     * The third is the interesting one: `filed=false` is "recorded and no case
     * opened", which is either a score that reached only the flag threshold or
     * a filing that failed and said so. Collapsing it into "not true" would
     * hide the second, which is the one somebody needs to know about.
     */
    expect(toFiled('true')).toBe(true);
    expect(toFiled('false')).toBe(false);
    expect(toFiled(undefined)).toBeUndefined();
    expect(toFiled('')).toBeUndefined();
    expect(toFiled('1')).toBeUndefined();
    expect(toFiled(true)).toBeUndefined();
  });

  it('reads all three at once, ignoring everything else in the query', () => {
    expect(
      filtersFrom({ detector: 'scam', filed: 'false', verdict: 'true_positive', page: '4' }),
    ).toEqual({ detector: 'scam', filed: false, verdict: 'true_positive' });

    expect(filtersFrom({})).toEqual({
      detector: undefined,
      filed: undefined,
      verdict: undefined,
    });
  });
});

describe('the href a decision comes back to', () => {
  it('is the bare path when nothing is filtered', () => {
    expect(detectionsHref()).toBe(DETECTIONS_PATH);
    expect(detectionsHref({})).toBe(DETECTIONS_PATH);
    expect(detectionsHref({ detector: undefined, filed: undefined, verdict: undefined })).toBe(
      DETECTIONS_PATH,
    );
  });

  it('carries only the filters that are set', () => {
    expect(detectionsHref({ detector: 'spam' })).toBe(`${DETECTIONS_PATH}?detector=spam`);
    expect(detectionsHref({ filed: false })).toBe(`${DETECTIONS_PATH}?filed=false`);
    expect(detectionsHref({ detector: 'scam', filed: true, verdict: 'false_positive' })).toBe(
      `${DETECTIONS_PATH}?detector=scam&filed=true&verdict=false_positive`,
    );
  });

  it('always lands on this console and never anywhere else', () => {
    /*
     * The destination of a Server Action's redirect. It is rebuilt from the
     * closed lists rather than taken from the form, so there is no input that
     * can make it point off this page — which is what keeps a hidden field
     * carrying the operator's filters from being an open redirect.
     */
    const everything = [...TRUST_DETECTORS].flatMap((detector) =>
      [true, false, undefined].flatMap((filed) =>
        [...DETECTION_VERDICTS, undefined].map((verdict) =>
          detectionsHref({ detector, filed, verdict }),
        ),
      ),
    );

    for (const href of everything) {
      expect(href.startsWith(`${DETECTIONS_PATH}?`)).toBe(true);
      expect(href).not.toContain('//');
    }
  });

  it('round-trips through the readers', () => {
    for (const detector of TRUST_DETECTORS) {
      for (const filed of [true, false, undefined]) {
        for (const verdict of [...DETECTION_VERDICTS, undefined]) {
          const href = detectionsHref({ detector, filed, verdict });
          const query = Object.fromEntries(new URL(href, 'https://x.test').searchParams);
          expect(filtersFrom(query)).toEqual({ detector, filed, verdict });
        }
      }
    }
  });
});
