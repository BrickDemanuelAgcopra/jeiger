/**
 * `TS-3`'s detector rules (P85b · TASK-085b; ADR-100).
 *
 * The task's acceptance names "threshold tests per detector with mocked
 * models". The *model* half lives in `apps/api`, where a real `AiService`
 * drives a fake provider; what is proved here is the half a model cannot get
 * wrong — the arithmetic every one of those cases ultimately asserts, swept
 * rather than sampled.
 *
 * Four properties carry the design:
 *
 *  1. **There is nowhere to put an action.** `trustDetectionOutcome` answers
 *     two lists, `filed` and `flagged`, for any scores and any thresholds —
 *     P70's posture ("nothing is decided by a machine until an administrator
 *     says so") stated as a *type* rather than as a comment. The runtime half
 *     of that claim is `detectors-never-enforce.test.ts` in `apps/api`.
 *  2. **No threshold set means nothing happens**, which is what makes "a fresh
 *     deployment sends nothing anywhere" true.
 *  3. **A detector cannot speak about a subject it does not cover**, whatever
 *     it scored — the rule a prompt has every opportunity to break.
 *  4. **Each act is monotone in its own score** and independent of the other
 *     detectors'.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DECEPTION_SIGNALS,
  DEFAULT_DECEPTION_MODEL_PARAMS,
  DEFAULT_TRUST_DETECTOR_REASONS,
  DeceptionModelParamsSchema,
  deceptionNote,
  deceptionRisk,
  detectorAllowedFor,
  detectorReason,
  detectorsFor,
  locateEvidence,
  parseTrustDetectorAnswer,
  POLICY_FINDING_KINDS,
  TEXT_TRUST_DETECTORS,
  TRUST_DETECTOR_SUBJECTS,
  TRUST_DETECTORS,
  trustDetectionOutcome,
  trustDetectorsActive,
  type CaseEntityType,
  type DeceptionFacts,
  type TrustDetector,
} from '../src/index.js';

const NONE = {};

/** Facts that fire nothing, so each test turns on exactly one signal. */
const QUIET: DeceptionFacts = {
  accountAgeHours: 10_000,
  deviceCount: 1,
  sharedDeviceCount: 0,
  emailVerified: true,
  phoneVerified: true,
  reportsReceived: 0,
  actionedCases: 0,
  locationFindings: 0,
};

describe('the catalogue', () => {
  it('gives every text detector a policy finding kind to be rendered under', () => {
    for (const detector of TEXT_TRUST_DETECTORS) {
      expect(POLICY_FINDING_KINDS).toContain(detector);
    }
  });

  it('leaves deception out of the text detectors — it is arithmetic, not a prompt', () => {
    expect(TEXT_TRUST_DETECTORS).not.toContain('deception');
    expect(TRUST_DETECTORS).toContain('deception');
  });

  it('names a report reason for every detector', () => {
    for (const detector of TRUST_DETECTORS) {
      expect(DEFAULT_TRUST_DETECTOR_REASONS[detector]).toBeTruthy();
      // An operator's row wins; an empty or missing one falls back.
      expect(detectorReason(detector, {})).toBe(DEFAULT_TRUST_DETECTOR_REASONS[detector]);
      expect(detectorReason(detector, { [detector]: 'custom' })).toBe('custom');
      expect(detectorReason(detector, { [detector]: '' })).toBe(
        DEFAULT_TRUST_DETECTOR_REASONS[detector],
      );
    }
  });
});

describe('which detector may speak about what', () => {
  it('lets the three language judgements speak about anything', () => {
    for (const detector of ['spam', 'scam', 'hate_harassment'] as const) {
      expect(TRUST_DETECTOR_SUBJECTS[detector]).toEqual([]);
      expect(detectorAllowedFor(detector, 'media')).toBe(true);
      expect(detectorAllowedFor(detector, null)).toBe(true);
    }
  });

  it('confines fake_profile to an account and fake_review to a review or a response', () => {
    expect(detectorAllowedFor('fake_profile', 'user')).toBe(true);
    expect(detectorAllowedFor('fake_profile', 'media')).toBe(false);
    expect(detectorAllowedFor('fake_review', 'review')).toBe(true);
    expect(detectorAllowedFor('fake_review', 'response')).toBe(true);
    expect(detectorAllowedFor('fake_review', 'user')).toBe(false);
  });

  it('refuses a subject-listing detector when the caller could not say what this is', () => {
    // A group submission is scanned before the row exists. Only a detector that
    // applies to everything may answer then.
    expect(detectorAllowedFor('fake_profile', null)).toBe(false);
    expect(detectorsFor(null)).toEqual(['spam', 'scam', 'hate_harassment']);
  });

  it('asks only the detectors a subject allows', () => {
    expect(detectorsFor('review')).toContain('fake_review');
    expect(detectorsFor('review')).not.toContain('fake_profile');
    expect(detectorsFor('user')).toContain('fake_profile');
    expect(detectorsFor('user')).not.toContain('fake_review');
  });
});

describe('trustDetectionOutcome — per detector', () => {
  /*
   * The table the acceptance criterion asks for, run once per detector so a
   * failure names the one that broke rather than "the rule".
   */
  const SUBJECT: Record<TrustDetector, CaseEntityType> = {
    spam: 'group',
    scam: 'group',
    hate_harassment: 'comment',
    fake_profile: 'user',
    fake_review: 'review',
    deception: 'user',
  };

  for (const detector of TRUST_DETECTORS) {
    const entityType = SUBJECT[detector];

    it(`${detector}: under the file threshold does not file`, () => {
      const outcome = trustDetectionOutcome(
        { [detector]: 0.49 },
        { [detector]: 0.5 },
        NONE,
        entityType,
        TRUST_DETECTORS,
      );
      expect(outcome.filed).toEqual([]);
      expect(outcome.flagged).toEqual([]);
    });

    it(`${detector}: at the file threshold files`, () => {
      const outcome = trustDetectionOutcome(
        { [detector]: 0.5 },
        { [detector]: 0.5 },
        NONE,
        entityType,
        TRUST_DETECTORS,
      );
      expect(outcome.filed).toEqual([{ detector, score: 0.5, threshold: 0.5 }]);
      expect(outcome.flagged).toEqual([]);
    });

    it(`${detector}: the flag threshold annotates and never files`, () => {
      const outcome = trustDetectionOutcome(
        { [detector]: 0.9 },
        NONE,
        { [detector]: 0.5 },
        entityType,
        TRUST_DETECTORS,
      );
      expect(outcome.filed).toEqual([]);
      expect(outcome.flagged).toHaveLength(1);
    });

    it(`${detector}: with no threshold configured, 1.0 does nothing`, () => {
      const outcome = trustDetectionOutcome(
        { [detector]: 1 },
        NONE,
        NONE,
        entityType,
        TRUST_DETECTORS,
      );
      expect(outcome.filed).toEqual([]);
      expect(outcome.flagged).toEqual([]);
    });

    it(`${detector}: reaching both maps appears in both lists`, () => {
      const outcome = trustDetectionOutcome(
        { [detector]: 0.95 },
        { [detector]: 0.9 },
        { [detector]: 0.3 },
        entityType,
        TRUST_DETECTORS,
      );
      expect(outcome.filed).toHaveLength(1);
      expect(outcome.flagged).toHaveLength(1);
    });

    it(`${detector}: another detector's threshold does not act on this score`, () => {
      const other = TRUST_DETECTORS.find((name) => name !== detector);
      const outcome = trustDetectionOutcome(
        { [detector]: 1 },
        { [other as string]: 0 },
        NONE,
        entityType,
        TRUST_DETECTORS,
      );
      expect(outcome.filed.map((signal) => signal.detector)).not.toContain(detector);
    });
  }

  it('drops a detector the subject does not allow, whatever it scored', () => {
    const outcome = trustDetectionOutcome(
      { fake_review: 1, spam: 1 },
      { fake_review: 0, spam: 0 },
      NONE,
      'group',
      TRUST_DETECTORS,
    );
    expect(outcome.filed.map((signal) => signal.detector)).toEqual(['spam']);
  });

  it('ignores a score for a name that is not a detector', () => {
    const outcome = trustDetectionOutcome(
      { self_harm: 1 },
      { self_harm: 0, spam: 0.5 },
      NONE,
      'user',
      TRUST_DETECTORS,
    );
    expect(outcome.filed).toEqual([]);
  });

  /*
   * The bug this argument exists to prevent.
   *
   * `deception` lists `user` among its subjects, so a *profile* scan that
   * passed the whole catalogue would let a chat prompt's `deception` score
   * open a case — and take that account's `trust_detections_unique` row for
   * the day, which would silently stop the real Deception Detector filing its
   * own finding. `TEXT_TRUST_DETECTORS` is what the text pass passes.
   */
  it('drops a detector the caller did not ask for, even one this subject allows', () => {
    const scores = { deception: 1, fake_profile: 1 };
    const thresholds = { deception: 0.1, fake_profile: 0.1 };

    const asked = trustDetectionOutcome(scores, thresholds, NONE, 'user', TEXT_TRUST_DETECTORS);
    expect(asked.filed.map((signal) => signal.detector)).toEqual(['fake_profile']);

    // And the whole catalogue is what the nightly detector's own caller uses.
    const everything = trustDetectionOutcome(scores, thresholds, NONE, 'user', TRUST_DETECTORS);
    expect(everything.filed.map((signal) => signal.detector).toSorted()).toEqual([
      'deception',
      'fake_profile',
    ]);
  });

  it('treats a zero threshold as set, and acts on everything', () => {
    const outcome = trustDetectionOutcome({ spam: 0 }, { spam: 0 }, NONE, 'user', TRUST_DETECTORS);
    expect(outcome.filed).toHaveLength(1);
  });

  it('ignores a NaN score rather than acting on it', () => {
    const outcome = trustDetectionOutcome(
      { spam: Number.NaN },
      { spam: 0 },
      NONE,
      'user',
      TRUST_DETECTORS,
    );
    expect(outcome.filed).toEqual([]);
  });
});

describe('trustDetectionOutcome — the laws', () => {
  const score = fc.double({ min: 0, max: 1, noNaN: true });
  const scores = fc.dictionary(fc.constantFrom(...TRUST_DETECTORS), score);
  const thresholds = fc.dictionary(fc.constantFrom(...TRUST_DETECTORS), score);

  it('answers nothing but findings — there is no action to take', () => {
    fc.assert(
      fc.property(scores, thresholds, thresholds, (given, file, flag) => {
        const outcome = trustDetectionOutcome(given, file, flag, 'user', TRUST_DETECTORS);
        expect(Object.keys(outcome).toSorted()).toEqual(['filed', 'flagged']);
        for (const signal of [...outcome.filed, ...outcome.flagged]) {
          expect(Object.keys(signal).toSorted()).toEqual(['detector', 'score', 'threshold']);
        }
      }),
    );
  });

  it('does nothing at all when no threshold is set', () => {
    fc.assert(
      fc.property(scores, (given) => {
        const outcome = trustDetectionOutcome(given, NONE, NONE, 'user', TRUST_DETECTORS);
        expect(outcome.filed).toEqual([]);
        expect(outcome.flagged).toEqual([]);
      }),
    );
  });

  it('is monotone: raising a score never removes a finding', () => {
    fc.assert(
      fc.property(score, score, thresholds, thresholds, (low, bump, file, flag) => {
        const high = Math.min(1, low + Math.abs(bump));
        const before = trustDetectionOutcome({ spam: low }, file, flag, 'user', TRUST_DETECTORS);
        const after = trustDetectionOutcome({ spam: high }, file, flag, 'user', TRUST_DETECTORS);
        expect(after.filed.length).toBeGreaterThanOrEqual(before.filed.length);
        expect(after.flagged.length).toBeGreaterThanOrEqual(before.flagged.length);
      }),
    );
  });

  it('records the threshold that was in force, not the score', () => {
    fc.assert(
      fc.property(score, score, (given, at) => {
        const outcome = trustDetectionOutcome(
          { spam: given },
          { spam: at },
          NONE,
          'user',
          TRUST_DETECTORS,
        );
        for (const signal of outcome.filed) expect(signal.threshold).toBe(at);
      }),
    );
  });
});

describe('trustDetectorsActive', () => {
  it('is false with no thresholds at all', () => {
    expect(trustDetectorsActive(NONE, NONE, [...TRUST_DETECTORS])).toBe(false);
  });

  it('is false when the only threshold names a detector this subject forbids', () => {
    expect(trustDetectorsActive({ fake_review: 0.5 }, NONE, detectorsFor('group'))).toBe(false);
  });

  it('is true for either map', () => {
    expect(trustDetectorsActive({ spam: 0.5 }, NONE, detectorsFor('group'))).toBe(true);
    expect(trustDetectorsActive(NONE, { spam: 0.5 }, detectorsFor('group'))).toBe(true);
  });

  it('counts a zero as set — it is a decision to act on everything', () => {
    expect(trustDetectorsActive({ spam: 0 }, NONE, detectorsFor('group'))).toBe(true);
  });
});

describe('parseTrustDetectorAnswer', () => {
  it('reads the documented shape', () => {
    const answer = parseTrustDetectorAnswer(
      '{"scores":{"spam":0.9},"evidence":{"spam":"buy now"}}',
    );
    expect(answer?.scores['spam']).toBe(0.9);
    expect(answer?.evidence?.['spam']).toBe('buy now');
  });

  it('reads it out of surrounding prose, as a model will send it', () => {
    expect(
      parseTrustDetectorAnswer('Here you go:\n{"scores":{"spam":0.1}}\nHope that helps.')?.scores[
        'spam'
      ],
    ).toBe(0.1);
  });

  it('tolerates a field a later prompt revision adds', () => {
    expect(parseTrustDetectorAnswer('{"scores":{"spam":0.1},"rationale":"…"}')).not.toBeNull();
  });

  it('answers null for prose, for broken JSON and for a score out of range', () => {
    expect(parseTrustDetectorAnswer('I would rather not.')).toBeNull();
    expect(parseTrustDetectorAnswer('{"scores":')).toBeNull();
    expect(parseTrustDetectorAnswer('{"scores":{"spam":1.4}}')).toBeNull();
    expect(parseTrustDetectorAnswer('{"scores":{"spam":"high"}}')).toBeNull();
  });
});

describe('locateEvidence', () => {
  const fields = { text: 'Send  me  BITCOIN at once', bio: null, name: undefined };

  it('finds the quotation and answers the field it is in', () => {
    // Matched case-insensitively and across the double spaces, and cut from the
    // original — so the moderator reads what was written, not what was quoted.
    expect(locateEvidence('send me bitcoin', fields)).toEqual({
      field: 'text',
      excerpt: 'Send  me  BITCOIN',
    });
  });

  it('returns the author’s spelling, not the model’s re-typing', () => {
    // The shouting is itself the signal, and an excerpt that lost it would be
    // indistinguishable from a quotation the model invented.
    const shouting = { text: 'Hello.  BUY MY CRYPTO COURSE!!!   DM me' };
    expect(locateEvidence('buy my crypto course', shouting)).toEqual({
      field: 'text',
      excerpt: 'BUY MY CRYPTO COURSE',
    });
  });

  it('cuts to the end of the field when the quotation runs to it', () => {
    expect(locateEvidence('DM ME', { text: 'Hello.  BUY NOW   dm me' })).toEqual({
      field: 'text',
      excerpt: 'dm me',
    });
  });

  it('survives a lowercasing that changes length', () => {
    // 'İ'.toLowerCase() is two characters, which is why the index map exists.
    const field = { text: 'İSTANBUL deals' };
    const found = locateEvidence('i̇stanbul deals', field);
    expect(found?.field).toBe('text');
    expect(found?.excerpt).toBe('İSTANBUL deals');
  });

  it('drops a quotation that is not in the text — an invented one reads like a real one', () => {
    expect(locateEvidence('send me your bank details', fields)).toBeNull();
  });

  it('ignores an empty quotation and an absent field', () => {
    expect(locateEvidence('   ', fields)).toBeNull();
    expect(locateEvidence('anything', { bio: null })).toBeNull();
  });
});

describe('deceptionRisk — per signal', () => {
  const params = DEFAULT_DECEPTION_MODEL_PARAMS;

  const FIRES: Record<(typeof DECEPTION_SIGNALS)[number], Partial<DeceptionFacts>> = {
    new_account: { accountAgeHours: params.newAccountHours - 1 },
    device_shared: { sharedDeviceCount: 1 },
    many_devices: { deviceCount: params.maxDevices + 1 },
    unverified_contact: { emailVerified: false, phoneVerified: null },
    reports_received: { reportsReceived: params.reportsThreshold },
    prior_cases: { actionedCases: params.actionedCaseThreshold },
    location_flagged: { locationFindings: 1 },
  };

  it('fires nothing on quiet facts', () => {
    const assessment = deceptionRisk(QUIET, params);
    expect(assessment.signals).toEqual([]);
    expect(assessment.score).toBe(0);
  });

  for (const signal of DECEPTION_SIGNALS) {
    it(`${signal}: fires on its own fact and on nothing else`, () => {
      const assessment = deceptionRisk({ ...QUIET, ...FIRES[signal] }, params);
      expect(assessment.signals).toEqual([signal]);
      expect(assessment.score).toBeGreaterThan(0);
    });
  }

  it('is exactly at the boundary, not one short of it', () => {
    expect(
      deceptionRisk({ ...QUIET, accountAgeHours: params.newAccountHours }, params).signals,
    ).toEqual([]);
    expect(deceptionRisk({ ...QUIET, deviceCount: params.maxDevices }, params).signals).toEqual([]);
    expect(
      deceptionRisk({ ...QUIET, reportsReceived: params.reportsThreshold - 1 }, params).signals,
    ).toEqual([]);
  });
});

describe('deceptionRisk — what a missing fact means', () => {
  const params = DEFAULT_DECEPTION_MODEL_PARAMS;

  it('raises nothing for a fact the platform could not read', () => {
    const unknown: DeceptionFacts = {
      accountAgeHours: null,
      deviceCount: null,
      sharedDeviceCount: null,
      emailVerified: null,
      phoneVerified: null,
      reportsReceived: null,
      actionedCases: null,
      locationFindings: null,
    };
    expect(deceptionRisk(unknown, params).signals).toEqual([]);
  });

  it('does not call an email-only account unverified because it has no number', () => {
    // `users_identifier_check` requires one of the pair, never both, so an
    // absent half must read as unknown rather than as unverified.
    expect(
      deceptionRisk({ ...QUIET, emailVerified: true, phoneVerified: null }, params).signals,
    ).toEqual([]);
    expect(
      deceptionRisk({ ...QUIET, emailVerified: null, phoneVerified: true }, params).signals,
    ).toEqual([]);
  });

  it('fires unverified_contact only when a known half is false and nothing is verified', () => {
    expect(
      deceptionRisk({ ...QUIET, emailVerified: false, phoneVerified: null }, params).signals,
    ).toEqual(['unverified_contact']);
    expect(
      deceptionRisk({ ...QUIET, emailVerified: false, phoneVerified: true }, params).signals,
    ).toEqual([]);
  });
});

describe('deceptionRisk — the laws', () => {
  const params = DEFAULT_DECEPTION_MODEL_PARAMS;

  const facts = fc.record<DeceptionFacts>({
    accountAgeHours: fc.option(fc.double({ min: 0, max: 50_000, noNaN: true }), { nil: null }),
    deviceCount: fc.option(fc.integer({ min: 0, max: 50 }), { nil: null }),
    sharedDeviceCount: fc.option(fc.integer({ min: 0, max: 50 }), { nil: null }),
    emailVerified: fc.option(fc.boolean(), { nil: null }),
    phoneVerified: fc.option(fc.boolean(), { nil: null }),
    reportsReceived: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
    actionedCases: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
    locationFindings: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
  });

  it('always scores between 0 and 1, so it shares one threshold map', () => {
    fc.assert(
      fc.property(facts, (given) => {
        const { score } = deceptionRisk(given, params);
        expect(score).toBeGreaterThanOrEqual(0);
        expect(score).toBeLessThanOrEqual(1);
      }),
    );
  });

  it('scores 0 rather than NaN when every weight is zero', () => {
    const off = {
      ...params,
      weights: {
        newAccount: 0,
        deviceShared: 0,
        manyDevices: 0,
        unverifiedContact: 0,
        reportsReceived: 0,
        priorCases: 0,
        locationFlagged: 0,
      },
    };
    fc.assert(
      fc.property(facts, (given) => {
        expect(deceptionRisk(given, off).score).toBe(0);
      }),
    );
  });

  it('never repeats a signal, whatever the facts', () => {
    fc.assert(
      fc.property(facts, (given) => {
        const { signals } = deceptionRisk(given, params);
        expect(new Set(signals).size).toBe(signals.length);
      }),
    );
  });

  it('is the weight that fired over the weight that could have', () => {
    fc.assert(
      fc.property(facts, (given) => {
        const { score, weight, maxWeight } = deceptionRisk(given, params);
        expect(score).toBeCloseTo(maxWeight === 0 ? 0 : weight / maxWeight, 10);
      }),
    );
  });
});

describe('the shipped deception model', () => {
  it('parses against its own schema', () => {
    expect(DeceptionModelParamsSchema.safeParse(DEFAULT_DECEPTION_MODEL_PARAMS).success).toBe(true);
  });

  it('weighs a shared device and other people’s reports hardest', () => {
    const { weights } = DEFAULT_DECEPTION_MODEL_PARAMS;
    const heaviest = Math.max(...Object.values(weights));
    expect(weights.deviceShared).toBe(heaviest);
    expect(weights.reportsReceived).toBe(heaviest);
    expect(weights.newAccount).toBeLessThan(heaviest);
  });

  it('cannot reach 1.0 on any single signal — the detector is about a pattern', () => {
    for (const signal of DECEPTION_SIGNALS) {
      const weight = DEFAULT_DECEPTION_MODEL_PARAMS.weights;
      const total = Object.values(weight).reduce((sum, value) => sum + value, 0);
      expect(Math.max(...Object.values(weight)) / total).toBeLessThan(1);
      void signal;
    }
  });
});

describe('deceptionNote', () => {
  it('states facts and a version, and never a verdict', () => {
    const assessment = deceptionRisk(
      { ...QUIET, sharedDeviceCount: 2, reportsReceived: 5 },
      DEFAULT_DECEPTION_MODEL_PARAMS,
    );
    const note = deceptionNote(assessment, 3);
    expect(note).toContain('device_shared');
    expect(note).toContain('reports_received');
    expect(note).toContain('model v3');
    // The words a moderator must be the one to use.
    expect(note.toLowerCase()).not.toMatch(/fraud|fake|guilty|ban|suspend/u);
  });
});
