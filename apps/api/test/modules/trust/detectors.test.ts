/**
 * `TS-3`'s detectors (P85b · TASK-085b; ADR-100), against the acceptance line
 * this task states: **threshold tests per detector with mocked models.**
 *
 * The provider is mocked through the **real** `AiService` (the P84a rule, and
 * P85a's): two of the claims below are about the engine rather than about this
 * pass — that `ai.enabled` short-circuits before a provider is paid, and that a
 * refusal is indistinguishable from silence — and a fake port would assert
 * against the fake.
 *
 * The claims with the most riding on them are the ones about **what leaves the
 * building** and **what the platform does with the answer**:
 *
 * - every one of the four independent switches reaches the provider **zero
 *   times** rather than merely discarding its answer (three ship closed;
 *   `ai.enabled` defaults to `true` and is thrown by the test that covers it);
 * - the prompt carries nothing about who wrote the text;
 * - a quotation the model invented is dropped rather than shown to a moderator
 *   as though somebody had written it;
 * - a score past the filing threshold opens **one** case however many times the
 *   scan runs, and a filing failure leaves a row that says "not filed";
 * - and nothing, at any score, does anything but annotate and open a case.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_DECEPTION_MODEL_PARAMS, TEXT_TRUST_DETECTORS } from '@jeiger/contracts';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { DeceptionService } from '../../../src/modules/trust/detections/deception.service.js';
import { PolicyDetectorPass } from '../../../src/modules/trust/detections/policy-detector.pass.js';
import { TextDetectorService } from '../../../src/modules/trust/detections/text-detector.service.js';
import { PolicyScanService } from '../../../src/modules/trust/policy/policy-scan.service.js';
import type { NewDetection } from '../../../src/modules/trust/detections/detection.store.js';
import {
  FakeAiProvider,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from '../ai/support/ai-fakes.js';
import { FakeConfigStore } from '../business/support/fakes.js';
import { ALICE, BOB, CAROL, MODERATOR as DAVE } from './support/trust-fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

const REVIEW = '11111111-8585-4b58-8b58-858585858585';

const answerWith = (scores: Record<string, number>, evidence?: Record<string, string>): string =>
  JSON.stringify({ scores, ...(evidence === undefined ? {} : { evidence }) });

function detectorPrompt(overrides: Record<string, unknown> = {}) {
  return promptRow({
    key: 'trust.detectors',
    capability: 'chat',
    /*
     * **No feature key.** A detector runs for the platform, not for an
     * account; a key here would send every submission through `can()` and be
     * refused at `plan` for everybody (q543, ADR-097's rule for an unattended
     * caller).
     */
    featureKey: null,
    template: 'Score {{detectors}} for this {{kind}} on {{surface}}:\n{{text}}',
    ...overrides,
  } as never);
}

/** `FlagsService`, recording what it was asked. */
class FakeFlags {
  on = true;
  fail = false;
  readonly asked: { key: string; context: Record<string, unknown> }[] = [];

  async isOn(key: string, context: Record<string, unknown>): Promise<boolean> {
    this.asked.push({ key, context });
    if (this.fail) throw new Error('flags are unreachable');
    return this.on;
  }
}

/** `DetectionStore`, holding what was recorded. */
class FakeDetectionStore {
  readonly recorded: NewDetection[] = [];
  readonly attached: { detectionId: string; caseId: string }[] = [];
  /** Keys already seen, so the per-day UNIQUE is modelled rather than assumed. */
  private readonly seen = new Set<string>();
  private next = 0;
  failRecord = false;

  async record(input: NewDetection): Promise<string | null> {
    if (this.failRecord) throw new Error('the database is busy');
    const key = [input.detector, input.entityType, input.entityId, input.foundOn].join('|');
    this.recorded.push(input);
    if (this.seen.has(key)) return null;
    this.seen.add(key);
    this.next += 1;
    return `detection-${String(this.next)}`;
  }

  async attachCase(detectionId: string, caseId: string): Promise<void> {
    this.attached.push({ detectionId, caseId });
  }

  async forEntity(): Promise<[]> {
    return [];
  }

  async activeModel(): Promise<null> {
    return null;
  }
}

/** `TRUST_DETECTIONS`, recording every filing. */
class FakeDetections {
  readonly opened: {
    entityType: string;
    entityId: string;
    reason: string;
    detector: string;
    note: string;
  }[] = [];
  fail = false;
  private next = 0;

  async open(input: {
    entityType: string;
    entityId: string;
    reason: string;
    detector: string;
    note: string;
  }): Promise<{ caseId: string; opened: boolean }> {
    if (this.fail) throw new Error('the case store is unwell');
    this.opened.push(input);
    this.next += 1;
    return { caseId: `case-${String(this.next)}`, opened: true };
  }
}

describe('TS-3’s text detectors (P85b)', () => {
  let provider: FakeAiProvider;
  let config: FakeConfigStore;
  let flags: FakeFlags;
  let store: FakeDetectionStore;
  let detections: FakeDetections;

  const build = (
    options: { answer?: string; prompt?: Record<string, unknown>; failWith?: Error } = {},
  ) => {
    provider = new FakeAiProvider({
      answer: options.answer ?? answerWith({}),
      capabilities: ['chat'],
      ...(options.failWith === undefined ? {} : { failWith: options.failWith }),
    });
    const ai = new AiService(
      new FakePromptStore([detectorPrompt(options.prompt)]) as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      new FakeUsageService() as never,
      config as never,
      new FakeEntitlements() as never,
      openIntegrationGate(),
    );
    return new PolicyDetectorPass(
      new PolicyScanService(config as never),
      new TextDetectorService(config as never, flags as never, ai),
      store as never,
      config as never,
      detections as never,
    );
  };

  const subject = (overrides: Record<string, unknown> = {}) => ({
    surface: 'review',
    fields: { text: 'Wire me 500 USDT and I will double it.' },
    subject: { entityType: 'review' as const, entityId: REVIEW },
    ...overrides,
  });

  beforeEach(() => {
    flags = new FakeFlags();
    store = new FakeDetectionStore();
    detections = new FakeDetections();
    config = new FakeConfigStore({
      'ai.model_pricing': {},
      'moderation.prohibited_terms': [],
      'trust.detector_thresholds': {},
      'trust.detector_flag_thresholds': {},
    });
  });

  /* ------------------------------------------- the acceptance criterion */

  describe('per detector, against its two thresholds', () => {
    for (const detector of TEXT_TRUST_DETECTORS) {
      describe(detector, () => {
        // Every text detector may speak about a review except `fake_profile`,
        // whose subject is an account — so its case uses one.
        const target =
          detector === 'fake_profile'
            ? { subject: { entityType: 'user' as const, entityId: ALICE } }
            : {};

        beforeEach(() => {
          config.set('trust.detector_thresholds', { [detector]: 0.8 });
          config.set('trust.detector_flag_thresholds', { [detector]: 0.5 });
        });

        it('says nothing below both', async () => {
          const result = await build({ answer: answerWith({ [detector]: 0.2 }) }).scan(
            subject(target),
          );
          expect(result.findings).toEqual([]);
          expect(detections.opened).toEqual([]);
        });

        it('annotates between the two, and opens no case', async () => {
          const result = await build({ answer: answerWith({ [detector]: 0.6 }) }).scan(
            subject(target),
          );
          expect(result.findings.map((finding) => finding.kind)).toEqual([detector]);
          expect(result.findings[0]?.confidence).toBe(0.6);
          expect(detections.opened).toEqual([]);
        });

        it('opens a case at or above the filing threshold', async () => {
          const result = await build({ answer: answerWith({ [detector]: 0.95 }) }).scan(
            subject(target),
          );
          expect(result.findings).toHaveLength(1);
          expect(detections.opened).toHaveLength(1);
          expect(detections.opened[0]?.detector).toBe(`trust.text_detector.${detector}`);
        });

        it('with no threshold configured, 1.0 does nothing and the model is never asked', async () => {
          config.set('trust.detector_thresholds', {});
          config.set('trust.detector_flag_thresholds', {});
          const result = await build({ answer: answerWith({ [detector]: 1 }) }).scan(
            subject(target),
          );
          expect(result.findings).toEqual([]);
          expect(provider.callCount).toBe(0);
        });

        it('never enforces, however certain the model is', async () => {
          const result = await build({ answer: answerWith({ [detector]: 1 }) }).scan(
            subject(target),
          );
          // The outcome of a detector is a finding and a case. There is
          // nowhere in either shape to put a warning, a removal or a ban.
          for (const finding of result.findings) {
            expect(Object.keys(finding).toSorted()).toEqual([
              'confidence',
              'excerpt',
              'field',
              'kind',
            ]);
          }
        });
      });
    }
  });

  /* ------------------------------------------------- the four off-switches */

  /*
   * The model is asked five questions and can answer six. The sixth is the
   * Deception Detector's, whose subject is also an account — so a profile scan
   * is exactly where a prompt's `deception` score would slip through.
   */
  it('ignores a deception score from the text prompt, however it is configured', async () => {
    config.set('trust.detector_thresholds', { deception: 0.1, fake_profile: 0.9 });
    const result = await build({ answer: answerWith({ deception: 1 }) }).scan({
      surface: 'profile',
      fields: { bio: 'Hello there.' },
      subject: { entityType: 'user', entityId: ALICE },
    });

    expect(result.findings).toEqual([]);
    // Nothing recorded, so the nightly detector's own row for today is free.
    expect(store.recorded).toEqual([]);
    expect(detections.opened).toEqual([]);
  });

  describe('four independent switches, three of which ship closed', () => {
    beforeEach(() => {
      config.set('trust.detector_thresholds', { spam: 0.5 });
    });

    it('neither threshold map set: the provider is never reached', async () => {
      config.set('trust.detector_thresholds', {});
      await build({ answer: answerWith({ spam: 1 }) }).scan(subject());
      expect(provider.callCount).toBe(0);
    });

    it('a threshold set only for a detector this subject forbids: never reached', async () => {
      config.set('trust.detector_thresholds', { fake_profile: 0.5 });
      // `fake_profile` cannot speak about a review.
      await build({ answer: answerWith({ spam: 1 }) }).scan(subject());
      expect(provider.callCount).toBe(0);
    });

    // `ai.enabled` defaults to **true** (ADR-034's kill-switch argument), so
    // this is the one switch a test has to throw rather than inherit.
    it('ai.enabled off: the provider is never reached', async () => {
      config.set('ai.enabled', false);
      const result = await build({ answer: answerWith({ spam: 1 }) }).scan(subject());
      expect(provider.callCount).toBe(0);
      expect(result.findings).toEqual([]);
    });

    it('the flag off: the provider is never reached', async () => {
      flags.on = false;
      await build({ answer: answerWith({ spam: 1 }) }).scan(subject());
      expect(provider.callCount).toBe(0);
    });

    it('the prompt unregistered: the provider is never reached', async () => {
      config.set('trust.detector_prompt_key', 'trust.not_written');
      const result = await build({ answer: answerWith({ spam: 1 }) }).scan(subject());
      expect(provider.callCount).toBe(0);
      expect(result.findings).toEqual([]);
    });

    it('an unreachable flag service resolves the flag off', async () => {
      flags.fail = true;
      await build({ answer: answerWith({ spam: 1 }) }).scan(subject());
      expect(provider.callCount).toBe(0);
    });
  });

  /* ------------------------------------------------ what the model is told */

  describe('what the prompt carries', () => {
    beforeEach(() => {
      config.set('trust.detector_thresholds', { spam: 0.5 });
    });

    it('carries the text and nothing about who wrote it', async () => {
      await build({ answer: answerWith({ spam: 0.1 }) }).scan(subject());
      expect(provider.lastPrompt).toContain('Wire me 500 USDT');
      expect(provider.lastPrompt).not.toContain(ALICE);
      expect(provider.lastPrompt).not.toContain(REVIEW);
    });

    it('names only the detectors the subject allows', async () => {
      await build({ answer: answerWith({ spam: 0.1 }) }).scan(subject());
      expect(provider.lastPrompt).toContain('fake_review');
      expect(provider.lastPrompt).not.toContain('fake_profile');
    });

    it('truncates at trust.detector_max_chars rather than sending the lot', async () => {
      config.set('trust.detector_max_chars', 200);
      await build({ answer: answerWith({ spam: 0.1 }) }).scan(
        subject({ fields: { text: 'x'.repeat(5_000) } }),
      );
      expect(provider.lastPrompt.length).toBeLessThan(1_000);
    });

    it('asks the flag with the request’s country and no account', async () => {
      await build({ answer: answerWith({ spam: 0.1 }) }).scan(subject(), { region: 'DE' });
      expect(flags.asked[0]?.key).toBe('trust_detectors');
      expect(flags.asked[0]?.context).toEqual({ country: 'DE' });
    });
  });

  /* ------------------------------------------------------- the quotation */

  describe('the model’s quotation is verified, never trusted', () => {
    beforeEach(() => {
      config.set('trust.detector_flag_thresholds', { spam: 0.5 });
    });

    it('locates a real quotation and names the field it is in', async () => {
      const result = await build({
        answer: answerWith({ spam: 0.9 }, { spam: 'wire me 500 usdt' }),
      }).scan(subject());
      expect(result.findings[0]?.field).toBe('text');
      // The author's spelling, not the model's re-typing.
      expect(result.findings[0]?.excerpt).toBe('Wire me 500 USDT');
    });

    it('drops an invented quotation and keeps the finding', async () => {
      const result = await build({
        answer: answerWith({ spam: 0.9 }, { spam: 'send me your bank details' }),
      }).scan(subject());
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]?.excerpt).toBe('');
      expect(result.findings[0]?.field).toBe('submission');
    });
  });

  /* ----------------------------------------------------------- the filing */

  describe('recording and filing', () => {
    beforeEach(() => {
      config.set('trust.detector_thresholds', { spam: 0.5 });
    });

    it('records the score, the threshold in force and the prompt version', async () => {
      await build({ answer: answerWith({ spam: 0.9 }) }).scan(subject());
      expect(store.recorded[0]).toMatchObject({
        detector: 'spam',
        entityType: 'review',
        entityId: REVIEW,
        score: 0.9,
        threshold: 0.5,
        surface: 'review',
        modelKey: 'trust.detectors',
        modelVersion: 1,
      });
    });

    it('never records the text that was scored', async () => {
      await build({ answer: answerWith({ spam: 0.9 }, { spam: 'wire me 500 usdt' }) }).scan(
        subject(),
      );
      expect(store.recorded[0]?.detail).not.toContain('USDT');
      expect(detections.opened[0]?.note).not.toContain('USDT');
    });

    it('opens one case however many times the scan runs that day', async () => {
      const pass = build({ answer: answerWith({ spam: 0.9 }) });
      await pass.scan(subject());
      await pass.scan(subject());
      await pass.scan(subject());
      expect(store.recorded).toHaveLength(3);
      expect(detections.opened).toHaveLength(1);
    });

    it('leaves a row that says "not filed" when the filing fails', async () => {
      detections.fail = true;
      const result = await build({ answer: answerWith({ spam: 0.9 }) }).scan(subject());
      expect(store.recorded).toHaveLength(1);
      expect(store.attached).toEqual([]);
      // And the submission is still answered.
      expect(result.findings).toHaveLength(1);
    });

    it('annotates and never files a scan that carries no subject', async () => {
      // A group submission is scanned before the row exists.
      const result = await build({ answer: answerWith({ spam: 0.9 }) }).scan({
        surface: 'group',
        fields: { description: 'Wire me 500 USDT and I will double it.' },
      });
      expect(result.findings).toHaveLength(1);
      expect(store.recorded).toEqual([]);
      expect(detections.opened).toEqual([]);
    });

    it('renders a detector that reached both maps once', async () => {
      config.set('trust.detector_flag_thresholds', { spam: 0.1 });
      const result = await build({ answer: answerWith({ spam: 0.9 }) }).scan(subject());
      expect(result.findings).toHaveLength(1);
    });
  });

  /* --------------------------------------------------- it composes, always */

  describe('the deterministic half keeps its place', () => {
    it('runs the rules whether or not a detector is configured', async () => {
      const result = await build().scan({
        surface: 'group',
        fields: { description: 'Call me on +1 555 867 5309 or see https://example.com' },
      });
      expect(result.findings.map((finding) => finding.kind).toSorted()).toEqual([
        'contact_details',
        'external_link',
      ]);
      expect(provider.callCount).toBe(0);
    });

    it('keeps both halves, and scores the page by the worst of them', async () => {
      config.set('trust.detector_flag_thresholds', { spam: 0.5 });
      const result = await build({ answer: answerWith({ spam: 0.6 }) }).scan(
        subject({ fields: { text: 'Buy now at https://example.com' } }),
      );
      expect(result.findings.map((finding) => finding.kind).toSorted()).toEqual([
        'external_link',
        'spam',
      ]);
      // The rule scores 1; the detector scored 0.6. A queue sorts by the worst.
      expect(result.score).toBe(1);
    });
  });

  /* ------------------------------------------------------- it never blocks */

  describe('every failure answers the rules-only findings', () => {
    beforeEach(() => {
      config.set('trust.detector_thresholds', { spam: 0.5 });
    });

    it('a provider that throws', async () => {
      const result = await build({ failWith: new Error('the vendor is down') }).scan(subject());
      expect(result.findings).toEqual([]);
    });

    it('prose instead of JSON', async () => {
      const result = await build({ answer: 'I would rather not judge this.' }).scan(subject());
      expect(result.findings).toEqual([]);
    });

    it('a prompt registered under the wrong capability', async () => {
      const result = await build({
        answer: answerWith({ spam: 1 }),
        prompt: { capability: 'vision' },
      }).scan(subject());
      expect(result.findings).toEqual([]);
    });

    it('a store that will not take the finding', async () => {
      store.failRecord = true;
      const result = await build({ answer: answerWith({ spam: 0.9 }) }).scan(subject());
      // The finding still reaches the reviewer; only the case was lost.
      expect(result.findings).toHaveLength(1);
      expect(detections.opened).toEqual([]);
    });
  });
});

/* ========================================================================= */

/** `ACCOUNT_SIGNALS`, answering fixed numbers. */
class FakeSignals {
  answer: Record<string, unknown> | null = {
    accountAgeHours: 10_000,
    deviceCount: 1,
    sharedDeviceCount: 0,
    emailVerified: true,
    phoneVerified: true,
  };

  async signalsFor(): Promise<Record<string, unknown> | null> {
    return this.answer;
  }
}

describe('the Deception Detector (P85b)', () => {
  let config: FakeConfigStore;
  let store: FakeDetectionStore;
  let detections: FakeDetections;
  let signals: FakeSignals;
  let reportsAbout: number;
  let actionedCases: number;
  let locationFindings: number;
  /** The other two candidate sources — a case opened, and a P70 spoof finding. */
  let casedUsers: string[];
  let spoofedUsers: string[];

  const build = () => {
    const reports = {
      countAbout: async () => reportsAbout,
      reportedUsersSince: async () => [ALICE, BOB],
    };
    const cases = {
      countActionedAbout: async () => actionedCases,
      caseSubjectsSince: async () => casedUsers,
    };
    const verification = {
      countFindingsSince: async () => locationFindings,
      usersWithFindingsSince: async () => spoofedUsers,
    };
    return new DeceptionService(
      config as never,
      store as never,
      cases as never,
      reports as never,
      verification as never,
      signals as never,
      detections as never,
    );
  };

  beforeEach(() => {
    store = new FakeDetectionStore();
    detections = new FakeDetections();
    signals = new FakeSignals();
    reportsAbout = 0;
    actionedCases = 0;
    locationFindings = 0;
    casedUsers = [];
    spoofedUsers = [];
    config = new FakeConfigStore({ 'trust.detector_thresholds': {} });
  });

  it('scores nobody while the threshold is unset, and files nothing', async () => {
    reportsAbout = 99;
    const summary = await build().scan();
    expect(summary).toEqual({ scored: 0, findings: 0, filed: 0 });
    expect(detections.opened).toEqual([]);
  });

  it('scores an account and leaves it alone below the threshold', async () => {
    config.set('trust.detector_thresholds', { deception: 0.9 });
    reportsAbout = 5;
    const assessment = await build().score(ALICE);
    expect(assessment?.signals).toEqual(['reports_received']);
    expect(detections.opened).toEqual([]);
  });

  it('opens a case at or above the threshold, naming the signals and no verdict', async () => {
    config.set('trust.detector_thresholds', { deception: 0.3 });
    reportsAbout = 5;
    signals.answer = {
      accountAgeHours: 1,
      deviceCount: 9,
      sharedDeviceCount: 2,
      emailVerified: false,
      phoneVerified: null,
    };
    await build().score(ALICE);
    expect(detections.opened).toHaveLength(1);
    expect(detections.opened[0]?.detector).toBe('trust.deception');
    expect(detections.opened[0]?.reason).toBe('deception_risk');
    expect(detections.opened[0]?.note).toContain('device_shared');
    expect(detections.opened[0]?.note.toLowerCase()).not.toMatch(/fraud|ban|suspend/u);
  });

  it('records the catalogued default as model_version null while nobody has written one', async () => {
    config.set('trust.detector_thresholds', { deception: 0 });
    await build().score(ALICE);
    expect(store.recorded[0]?.modelKey).toBeNull();
    expect(store.recorded[0]?.modelVersion).toBeNull();
    // And the weights that produced it are the catalogued ones.
    expect(DEFAULT_DECEPTION_MODEL_PARAMS.weights.deviceShared).toBeGreaterThan(0);
  });

  it('opens one case a day however many times an account is scored', async () => {
    config.set('trust.detector_thresholds', { deception: 0 });
    const service = build();
    await service.score(ALICE);
    await service.score(ALICE);
    expect(detections.opened).toHaveLength(1);
  });

  it('scores nobody the module has heard nothing about', async () => {
    config.set('trust.detector_thresholds', { deception: 0 });
    // The candidate list is this module's own rows and nothing else — there is
    // no "every account" query, because `users` is `identity`'s.
    const summary = await build().scan();
    expect(summary.scored).toBe(2);
  });

  it('scores an account with a case or a spoof finding and no report at all', async () => {
    /*
     * The gap the three-source union closes. A detector opens a case with no
     * report — P70's spoof check does exactly that — so reports alone would
     * miss precisely the accounts this rule exists for.
     */
    config.set('trust.detector_thresholds', { deception: 0 });
    casedUsers = [CAROL];
    spoofedUsers = [DAVE];
    const summary = await build().scan();
    expect(summary.scored).toBe(4);
  });

  it('counts an account once when every source names it', async () => {
    config.set('trust.detector_thresholds', { deception: 0 });
    casedUsers = [ALICE];
    spoofedUsers = [ALICE, BOB];
    const summary = await build().scan();
    expect(summary.scored).toBe(2);
  });

  it('keeps scanning when one candidate source cannot be read', async () => {
    config.set('trust.detector_thresholds', { deception: 0 });
    const service = new DeceptionService(
      config as never,
      store as never,
      {
        countActionedAbout: async () => 0,
        caseSubjectsSince: async () => {
          throw new Error('the case table is busy');
        },
      } as never,
      { countAbout: async () => 0, reportedUsersSince: async () => [ALICE] } as never,
      { countFindingsSince: async () => 0, usersWithFindingsSince: async () => [] } as never,
      signals as never,
      detections as never,
    );
    expect((await service.scan()).scored).toBe(1);
  });

  it('skips an account that no longer exists rather than scoring nobody', async () => {
    config.set('trust.detector_thresholds', { deception: 0 });
    signals.answer = null;
    expect(await build().score(ALICE)).toBeNull();
    expect(detections.opened).toEqual([]);
  });
});
