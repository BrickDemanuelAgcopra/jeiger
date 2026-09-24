/**
 * The completion rules engine and the naming rules (`PROF-4`, `PROF-1`).
 *
 * P18's fourth acceptance criterion, "completion % test", at the level the
 * arithmetic actually lives: `computeProfileCompletion` is pure, and the
 * service around it does nothing but gather the elements. The gathering is
 * asserted in `apps/api/test/modules/profile/profile-completion.test.ts`; this
 * is the rule.
 *
 * The three properties worth pinning, because each is a decision rather than a
 * consequence:
 *
 * 1. **An unweighted element weighs one**, so an empty
 *    `profile.completion_weights` is the *absence* of a weighting rather than a
 *    guessed one — which is why that key has a default at all.
 * 2. **A weight of zero removes an element**, rather than leaving it listed and
 *    permanently incomplete.
 * 3. **100 is exact.** A profile with one thing left to do must not round up to
 *    complete; it is the one number here that has to be true.
 */

import { describe, expect, it } from 'vitest';

import {
  checkDisplayName,
  computeProfileCompletion,
  DEFAULT_PROFILE_PRIVACY,
  DM_CONTROLS,
} from '../src/profile.js';

const elements = (...done: boolean[]) =>
  done.map((complete, index) => ({ key: `e${index}`, complete }));

describe('computeProfileCompletion', () => {
  it('weighs every element the same when nothing is configured', () => {
    expect(computeProfileCompletion(elements(true, true, false, false)).pct).toBe(50);
    expect(computeProfileCompletion(elements(true, false, false, false)).pct).toBe(25);
    expect(computeProfileCompletion(elements(false, false)).pct).toBe(0);
  });

  it('is exactly 100 only when every element is done', () => {
    expect(computeProfileCompletion(elements(true, true, true)).pct).toBe(100);

    // 199 of 200 is 99.5%. Rounding would show a profile with one thing left as
    // finished, which is the failure this rule exists to prevent.
    const nearly = Array.from({ length: 200 }, (_v, index) => ({
      key: `e${index}`,
      complete: index !== 0,
    }));
    expect(computeProfileCompletion(nearly).pct).toBe(99);
  });

  it('honours a configured weight', () => {
    // A bio worth three ordinary elements: done, that is 3 of 5.
    const result = computeProfileCompletion(
      [
        { key: 'bio', complete: true },
        { key: 'language', complete: false },
        { key: 'photo', complete: false },
      ],
      { bio: 3 },
    );

    expect(result.pct).toBe(60);
    expect(result.elements.find((element) => element.key === 'bio')?.weight).toBe(3);
  });

  it('removes a zero-weighted element rather than listing it as never complete', () => {
    const result = computeProfileCompletion(
      [
        { key: 'bio', complete: true },
        { key: 'language', complete: false },
      ],
      { language: 0 },
    );

    expect(result.pct).toBe(100);
    expect(result.elements.map((element) => element.key)).toEqual(['bio']);
  });

  it('answers 0 rather than dividing by zero when every element is weighted out', () => {
    const result = computeProfileCompletion([{ key: 'bio', complete: true }], { bio: 0 });
    expect(result).toEqual({ pct: 0, elements: [] });
  });

  it('ignores a weight for an element that is not present', () => {
    // An administrator weighting a field that this caller's region does not
    // offer must not change what the caller sees.
    expect(computeProfileCompletion(elements(true, false), { ethnicity: 10 }).pct).toBe(50);
  });
});

describe('checkDisplayName', () => {
  // The catalogued defaults, restated here as the arguments they are: the
  // function takes them because every one is a config row, and a length written
  // into `profile.ts` would be a rule nobody could change without a deploy.
  const RULES = { minLength: 2, maxLength: 50, pattern: "^[\\p{L}\\p{M}\\p{N} '\\-._]+$" };

  it('accepts the names the pattern exists for', () => {
    for (const name of ['Ada', "O'Neill", 'Anne-Marie', 'J.R. Jr.', 'Ada Lovelace']) {
      expect(checkDisplayName(name, RULES), name).toBeNull();
    }
  });

  it('accepts scripts whose vowel signs are combining marks', () => {
    // `\p{M}` is not decoration: without it every Devanagari and Thai name is
    // refused, because their vowel signs are marks rather than letters.
    expect(checkDisplayName('अनुराग', RULES)).toBeNull();
    expect(checkDisplayName('สมชาย', RULES)).toBeNull();
    expect(checkDisplayName('李明', RULES)).toBeNull();
  });

  it('refuses what the length rules refuse', () => {
    expect(checkDisplayName('A', RULES)).toBe('too_short');
    expect(checkDisplayName('A'.repeat(51), RULES)).toBe('too_long');
    // Trimmed before measuring, so whitespace cannot buy length.
    expect(checkDisplayName('  A  ', RULES)).toBe('too_short');
  });

  it('refuses characters the pattern does not admit', () => {
    expect(checkDisplayName('Ada <script>', RULES)).toBe('invalid_characters');
    expect(checkDisplayName('Ada@example.com', RULES)).toBe('invalid_characters');
  });

  it('is the configured rule, not a fixed one', () => {
    const strict = { minLength: 5, maxLength: 8, pattern: '^[a-z]+$' };
    expect(checkDisplayName('Ada', strict)).toBe('too_short');
    expect(checkDisplayName('adalovelace', strict)).toBe('too_long');
    expect(checkDisplayName('adalove', strict)).toBeNull();
  });
});

describe('the shipped privacy defaults', () => {
  it('hides what a user has to have written first, and leaves messaging open', () => {
    // Four of the six ship hiding nothing because they hide *content* (or, for
    // P64's leaderboard opt-out, a listing that needs a played game first); the
    // fifth ships `anyone` because SOC-1 and the dating surfaces are built on
    // a first message being possible, and the sixth ships `true` because
    // P87d's link discloses nothing a signed-in account could not already read
    // — what keeps `PROF-6` closed on a fresh install is its flag.
    expect(DEFAULT_PROFILE_PRIVACY).toEqual({
      hideGroups: false,
      hideInterests: false,
      dmControl: 'anyone',
      hideStats: false,
      hideFromLeaderboard: false,
      allowProfileSharing: true,
    });
    expect(DM_CONTROLS).toContain(DEFAULT_PROFILE_PRIVACY.dmControl);
  });

  it('is frozen, so a caller cannot mutate the platform default', () => {
    expect(Object.isFrozen(DEFAULT_PROFILE_PRIVACY)).toBe(true);
  });
});
