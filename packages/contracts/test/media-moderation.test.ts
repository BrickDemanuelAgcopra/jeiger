/**
 * The media detector rules (`MED-1`; P85a · TASK-085a; ADR-099).
 *
 * The task's acceptance names "threshold tests per detector with mocked
 * models". The *model* half lives in `apps/api`, where a real `AiService`
 * drives a fake provider; what is proved here is the half a model cannot get
 * wrong — the arithmetic every one of those cases ultimately asserts, swept
 * rather than sampled.
 *
 * Three properties carry the design:
 *
 *  1. **Nothing is ever rejected.** For any scores and any thresholds. This is
 *     P70's posture ("nothing is decided by a machine until an administrator
 *     says so") stated as a law rather than as a comment.
 *  2. **No threshold set means nothing happens**, which is what makes "a fresh
 *     deployment sends no photograph anywhere" true.
 *  3. **Each act is monotone in its own score** and independent of the other
 *     detectors', so raising one number cannot un-hold an item.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  dHashFromGreyscale,
  hammingDistance,
  isPerceptualHash,
  mediaLabelsFrom,
  mediaModerationOutcome,
  MEDIA_DETECTORS,
  moderationThresholdsActive,
  ModerationThresholdsSchema,
  parseMediaVisionAnswer,
  PERCEPTUAL_HASH_HEIGHT,
  PERCEPTUAL_HASH_LENGTH,
  PERCEPTUAL_HASH_WIDTH,
} from '../src/index.js';

const NONE = {};

describe('mediaModerationOutcome — per detector', () => {
  /*
   * The table the acceptance criterion asks for, run once per detector so a
   * failure names the one that broke rather than "the rule".
   */
  for (const detector of MEDIA_DETECTORS) {
    describe(detector, () => {
      const hold = { [detector]: 0.8 };
      const blur = { [detector]: 0.5 };

      it('approves and says nothing below both thresholds', () => {
        const outcome = mediaModerationOutcome({ [detector]: 0.4 }, hold, blur);
        expect(outcome).toEqual({ status: 'approved', sensitive: false, signals: [] });
      });

      it('blurs but does not hold between the two', () => {
        const outcome = mediaModerationOutcome({ [detector]: 0.6 }, hold, blur);
        expect(outcome.status).toBe('approved');
        expect(outcome.sensitive).toBe(true);
        expect(outcome.signals).toEqual([
          {
            key: detector,
            score: 0.6,
            detail: 'Shown blurred until the viewer asks to see it.',
          },
        ]);
      });

      it('holds for a human at or above the hold threshold', () => {
        const outcome = mediaModerationOutcome({ [detector]: 0.8 }, hold, blur);
        expect(outcome.status).toBe('pending');
        expect(outcome.sensitive).toBe(true);
        expect(outcome.signals[0]?.detail).toBe('Held for review.');
      });

      it('acts at exactly the threshold, not above it', () => {
        expect(mediaModerationOutcome({ [detector]: 0.5 }, NONE, blur).sensitive).toBe(true);
        expect(mediaModerationOutcome({ [detector]: 0.499_999 }, NONE, blur).sensitive).toBe(false);
      });

      it('ignores the detector entirely when neither threshold is set', () => {
        const outcome = mediaModerationOutcome({ [detector]: 1 }, NONE, NONE);
        expect(outcome).toEqual({ status: 'approved', sensitive: false, signals: [] });
      });

      it('ignores a score the model did not produce', () => {
        expect(mediaModerationOutcome({}, hold, blur).signals).toEqual([]);
      });
    });
  }

  it('records only what it acted on, never every score it saw', () => {
    // A family photograph scored 0.02 for nudity leaves no permanent record of
    // a judgement nobody acted on.
    const outcome = mediaModerationOutcome(
      { nudity: 0.02, weapon: 0.9, qr_code: 0.01 },
      { weapon: 0.8 },
      NONE,
    );
    expect(outcome.signals.map((signal) => signal.key)).toEqual(['weapon']);
  });

  it('ignores a detector key nothing catalogues', () => {
    const outcome = mediaModerationOutcome({ wingspan: 1 }, { wingspan: 0.1 }, { wingspan: 0.1 });
    expect(outcome).toEqual({ status: 'approved', sensitive: false, signals: [] });
  });
});

describe('mediaModerationOutcome — properties', () => {
  const score = fc.double({ min: 0, max: 1, noNaN: true });
  const thresholds = fc.dictionary(fc.constantFrom(...MEDIA_DETECTORS), score, {
    maxKeys: MEDIA_DETECTORS.length,
  });
  const scores = fc.dictionary(fc.constantFrom(...MEDIA_DETECTORS), score, {
    maxKeys: MEDIA_DETECTORS.length,
  });

  it('never rejects, whatever it is shown', () => {
    fc.assert(
      fc.property(scores, thresholds, thresholds, (given, hold, blur) => {
        expect(mediaModerationOutcome(given, hold, blur).status).not.toBe('rejected');
      }),
    );
  });

  it('does nothing at all when no threshold is set', () => {
    fc.assert(
      fc.property(scores, (given) => {
        expect(mediaModerationOutcome(given, NONE, NONE)).toEqual({
          status: 'approved',
          sensitive: false,
          signals: [],
        });
      }),
    );
  });

  it('is monotone in every score: raising one can never un-hold or un-blur', () => {
    fc.assert(
      fc.property(
        scores,
        thresholds,
        thresholds,
        fc.constantFrom(...MEDIA_DETECTORS),
        (given, hold, blur, detector) => {
          const before = mediaModerationOutcome(given, hold, blur);
          const after = mediaModerationOutcome({ ...given, [detector]: 1 }, hold, blur);
          if (before.status === 'pending') expect(after.status).toBe('pending');
          if (before.sensitive) expect(after.sensitive).toBe(true);
        },
      ),
    );
  });

  it('emits a signal for exactly the detectors it acted on, each with its score', () => {
    fc.assert(
      fc.property(scores, thresholds, thresholds, (given, hold, blur) => {
        const outcome = mediaModerationOutcome(given, hold, blur);
        for (const signal of outcome.signals) {
          expect(given[signal.key as keyof typeof given]).toBe(signal.score);
        }
        expect(new Set(outcome.signals.map((s) => s.key)).size).toBe(outcome.signals.length);
        expect(outcome.status === 'pending' || outcome.sensitive).toBe(outcome.signals.length > 0);
      }),
    );
  });
});

describe('moderationThresholdsActive', () => {
  it('is false only when neither map holds a number — the "ask no model" state', () => {
    expect(moderationThresholdsActive(NONE, NONE)).toBe(false);
    expect(moderationThresholdsActive({ nudity: 0 }, NONE)).toBe(true);
    expect(moderationThresholdsActive(NONE, { nudity: 0 })).toBe(true);
  });

  it('treats zero as set, because zero acts on everything', () => {
    // A deployment that writes 0 means "blur every photograph", which is a
    // decision; it must not read the same as having written nothing.
    expect(moderationThresholdsActive(NONE, { nudity: 0 })).toBe(true);
    expect(mediaModerationOutcome({ nudity: 0 }, NONE, { nudity: 0 }).sensitive).toBe(true);
  });

  it('accepts the shape both config keys are declared with', () => {
    expect(ModerationThresholdsSchema.safeParse({ nudity: 0.8 }).success).toBe(true);
    expect(ModerationThresholdsSchema.safeParse({ nudity: 1.2 }).success).toBe(false);
    // An unknown key parses and is ignored by the rule, so a detector added
    // later does not make the whole row unreadable.
    expect(ModerationThresholdsSchema.safeParse({ future_detector: 0.5 }).success).toBe(true);
  });
});

describe('parseMediaVisionAnswer', () => {
  it('reads JSON wrapped in prose or a code fence', () => {
    const answer = parseMediaVisionAnswer(
      'Sure!\n```json\n{"scores":{"nudity":0.9},"labels":["ramen"]}\n```\n',
    );
    expect(answer?.scores).toEqual({ nudity: 0.9 });
    expect(answer?.labels).toEqual(['ramen']);
  });

  it('keeps a field the prompt added, rather than refusing the whole answer', () => {
    const answer = parseMediaVisionAnswer('{"scores":{"weapon":0.1},"rationale":"a toy"}');
    expect(answer?.scores).toEqual({ weapon: 0.1 });
  });

  it('is null for prose, for a missing scores object and for an out-of-range score', () => {
    expect(parseMediaVisionAnswer('I think it looks fine.')).toBeNull();
    expect(parseMediaVisionAnswer('{"labels":["ramen"]}')).toBeNull();
    expect(parseMediaVisionAnswer('{"scores":{"nudity":4}}')).toBeNull();
    expect(parseMediaVisionAnswer('')).toBeNull();
  });
});

describe('mediaLabelsFrom', () => {
  it('normalises a label and drops prose the model wrote instead of a key', () => {
    expect(
      mediaLabelsFrom({ scores: {}, labels: ['Ramen', 'street food', 'a lovely plate of pasta!'] }),
    ).toEqual(['ramen', 'street_food']);
  });

  it('de-duplicates and survives an answer with no labels', () => {
    expect(mediaLabelsFrom({ scores: {}, labels: ['ramen', 'RAMEN'] })).toEqual(['ramen']);
    expect(mediaLabelsFrom({ scores: {} })).toEqual([]);
  });
});

/** A 9x8 greyscale grid built from a per-pixel function. */
function grid(fill: (x: number, y: number) => number): Uint8Array {
  const pixels = new Uint8Array(PERCEPTUAL_HASH_WIDTH * PERCEPTUAL_HASH_HEIGHT);
  for (let y = 0; y < PERCEPTUAL_HASH_HEIGHT; y += 1) {
    for (let x = 0; x < PERCEPTUAL_HASH_WIDTH; x += 1) {
      pixels[y * PERCEPTUAL_HASH_WIDTH + x] = fill(x, y);
    }
  }
  return pixels;
}

describe('dHashFromGreyscale', () => {
  it('produces a well-formed hash of the documented length', () => {
    const hash = dHashFromGreyscale(grid((x) => x * 20));
    expect(hash).toHaveLength(PERCEPTUAL_HASH_LENGTH);
    expect(isPerceptualHash(hash)).toBe(true);
  });

  it('is all zeroes for a flat image, because brighter is strict', () => {
    expect(dHashFromGreyscale(grid(() => 128))).toBe('0'.repeat(PERCEPTUAL_HASH_LENGTH));
  });

  it('is all ones for a left-to-right dark gradient', () => {
    expect(dHashFromGreyscale(grid((x) => 255 - x * 20))).toBe('f'.repeat(PERCEPTUAL_HASH_LENGTH));
  });

  it('refuses a buffer that is not exactly the grid', () => {
    // Silently hashing a truncated buffer would compare equal to anything that
    // shared its first rows — a false stolen-photo match.
    expect(() => dHashFromGreyscale(new Uint8Array(10))).toThrow(RangeError);
  });

  it('is deterministic and survives a uniform brightness shift', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 200 }), {
          minLength: PERCEPTUAL_HASH_WIDTH * PERCEPTUAL_HASH_HEIGHT,
          maxLength: PERCEPTUAL_HASH_WIDTH * PERCEPTUAL_HASH_HEIGHT,
        }),
        fc.integer({ min: 0, max: 55 }),
        (values, shift) => {
          const base = Uint8Array.from(values);
          const brighter = Uint8Array.from(values.map((value) => value + shift));
          // A re-encode that lifts every pixel equally is the commonest thing
          // that happens to a photograph, and it must not move the hash.
          expect(dHashFromGreyscale(brighter)).toBe(dHashFromGreyscale(base));
        },
      ),
    );
  });
});

describe('hammingDistance', () => {
  // fast-check 4 removed `hexaString`; a unit arbitrary is the replacement, and
  // `minLength`/`maxLength` count units rather than characters — which is the
  // same thing here only because every unit is one character.
  const hash = fc.string({
    unit: fc.constantFrom(...'0123456789abcdef'),
    minLength: PERCEPTUAL_HASH_LENGTH,
    maxLength: PERCEPTUAL_HASH_LENGTH,
  });

  it('is zero for a hash against itself and symmetric', () => {
    fc.assert(
      fc.property(hash, hash, (left, right) => {
        expect(hammingDistance(left, left)).toBe(0);
        expect(hammingDistance(left, right)).toBe(hammingDistance(right, left));
      }),
    );
  });

  it('counts every bit when the hashes are opposite', () => {
    expect(hammingDistance('0'.repeat(16), 'f'.repeat(16))).toBe(64);
  });

  it('is null for anything that is not a hash, rather than a flattering zero', () => {
    expect(hammingDistance('nope', '0'.repeat(16))).toBeNull();
    expect(hammingDistance('', '')).toBeNull();
  });
});
