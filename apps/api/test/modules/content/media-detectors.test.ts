/**
 * `MED-1`'s detectors (P85a · TASK-085a; ADR-099), against the acceptance line
 * this task states: **threshold tests per detector with mocked models.**
 *
 * The provider is mocked through the **real** `AiService` (the P84a rule): two
 * of the claims below are about the engine rather than about this pipeline —
 * that a `chat` row reached through `vision()` refuses, and that `ai.enabled`
 * short-circuits before a provider is paid — and a fake port would assert
 * against the fake.
 *
 * The claims with the most riding on them are the ones about what **leaves the
 * building**. This is the first caller in the repository that sends pictures
 * that are not the caller's own, so `readOriginal` is asserted never to be
 * called (it still carries its EXIF), the prompt is asserted to carry nothing
 * about the uploader, and every one of the four independent off-switches is
 * checked to reach the provider zero times rather than merely to discard its
 * answer.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { MediaDetectorPass } from '../../../src/modules/content/media/moderation/media-detector.pass.js';
import { RulesOnlyModerationPass } from '../../../src/modules/content/media/moderation/rules-only.pass.js';
import type { ModerationSubject } from '../../../src/modules/content/media/media.types.js';
import {
  FakeAiProvider,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from '../ai/support/ai-fakes.js';
import { FakeConfigStore } from '../business/support/fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

const MEDIA_ID = '66666666-8585-4855-8855-858585858585';
const OWNER = '11111111-8585-4855-8855-858585858585';
const OTHER_OWNER = '22222222-8585-4855-8855-858585858585';

const DETECTORS = ['nudity', 'weapon', 'qr_code', 'celebrity'] as const;

const answerWith = (scores: Record<string, number>, labels?: string[]): string =>
  JSON.stringify({ scores, ...(labels === undefined ? {} : { labels }) });

function visionPrompt(overrides: Record<string, unknown> = {}) {
  return promptRow({
    key: 'moderation.media_vision',
    capability: 'vision',
    /*
     * **No feature key.** A detector runs for the platform, not for an
     * account; a key here would send every upload through `can()` and be
     * refused at `plan` for everybody (q543, ADR-097's rule for an unattended
     * caller).
     */
    featureKey: null,
    template: 'Score the image. Kind {{kind}}, type {{mimeType}}.',
    ...overrides,
  } as never);
}

/** `RejectedHashLookup` — nothing has been rejected unless a test says so. */
class FakeRejected {
  rejected = new Set<string>();
  async hasRejected(contentHash: string): Promise<boolean> {
    return this.rejected.has(contentHash);
  }
}

/** `PerceptualMatchLookup`, recording what it was asked. */
class FakeMatches {
  asked: { hash: string; ownerType: string; ownerId: string }[] = [];
  foreign = new Set<string>();
  fail = false;

  async hasForeignMatch(hash: string, ownerType: string, ownerId: string): Promise<boolean> {
    this.asked.push({ hash, ownerType, ownerId });
    if (this.fail) throw new Error('the database is busy');
    return this.foreign.has(hash);
  }
}

class FakeFlags {
  on = true;
  fail = false;
  async isOn(): Promise<boolean> {
    if (this.fail) throw new Error('flags are unreachable');
    return this.on;
  }
}

describe('MED-1’s media detectors (P85a)', () => {
  let provider: FakeAiProvider;
  let config: FakeConfigStore;
  let matches: FakeMatches;
  let rejected: FakeRejected;
  let flags: FakeFlags;
  /** Set true by a subject whose `readOriginal` is touched. Must stay false. */
  let originalRead: boolean;

  const subject = (overrides: Partial<ModerationSubject> = {}): ModerationSubject => ({
    mediaId: MEDIA_ID,
    ownerType: 'business',
    ownerId: OWNER,
    kind: 'image',
    contentHash: 'c'.repeat(64),
    byteSize: 1_000,
    width: 800,
    height: 600,
    durationSeconds: null,
    mime: 'image/png',
    readOriginal: async () => {
      originalRead = true;
      return Buffer.from('the original, EXIF and all');
    },
    readVariant: async () => ({
      data: Buffer.from('derived pixels'),
      mimeType: 'image/webp',
      width: 800,
      height: 600,
    }),
    perceptualHash: 'abcdef0123456789',
    ...overrides,
  });

  const build = (
    options: { answer?: string; prompt?: Record<string, unknown>; failWith?: Error } = {},
  ) => {
    provider = new FakeAiProvider({
      answer: options.answer ?? answerWith({}),
      capabilities: ['chat', 'vision'],
      ...(options.failWith === undefined ? {} : { failWith: options.failWith }),
    });
    const ai = new AiService(
      new FakePromptStore([visionPrompt(options.prompt)]) as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      new FakeUsageService() as never,
      config as never,
      new FakeEntitlements() as never,
      openIntegrationGate(),
    );
    return new MediaDetectorPass(
      new RulesOnlyModerationPass(config as never, rejected as never),
      config as never,
      flags as never,
      ai,
      matches as never,
    );
  };

  beforeEach(() => {
    matches = new FakeMatches();
    rejected = new FakeRejected();
    flags = new FakeFlags();
    originalRead = false;
    config = new FakeConfigStore({
      'ai.model_pricing': {},
      'moderation.thresholds': {},
      'moderation.blur_thresholds': {},
    });
  });

  /* ------------------------------------------- the acceptance criterion */

  describe('per detector, against its two thresholds', () => {
    for (const detector of DETECTORS) {
      describe(detector, () => {
        beforeEach(() => {
          config.set('moderation.thresholds', { [detector]: 0.8 });
          config.set('moderation.blur_thresholds', { [detector]: 0.5 });
        });

        it('approves quietly below both', async () => {
          const outcome = await build({ answer: answerWith({ [detector]: 0.2 }) }).run(subject());
          expect(outcome.status).toBe('approved');
          expect(outcome.sensitive).toBe(false);
          expect(outcome.signals).toEqual([]);
        });

        it('blurs between the two, and stays approved', async () => {
          const outcome = await build({ answer: answerWith({ [detector]: 0.6 }) }).run(subject());
          expect(outcome.status).toBe('approved');
          expect(outcome.sensitive).toBe(true);
          expect(outcome.signals.map((signal) => signal.key)).toEqual([detector]);
          expect(outcome.signals[0]?.score).toBe(0.6);
        });

        it('holds for a human at or above the hold threshold', async () => {
          const outcome = await build({ answer: answerWith({ [detector]: 0.95 }) }).run(subject());
          expect(outcome.status).toBe('pending');
          expect(outcome.signals[0]?.detail).toBe('Held for review.');
        });

        it('never rejects, however certain the model is', async () => {
          const outcome = await build({ answer: answerWith({ [detector]: 1 }) }).run(subject());
          // P70's posture: nothing is decided by a machine until a person says
          // so. A rejection is a user-visible accusation.
          expect(outcome.status).not.toBe('rejected');
        });

        it('does nothing at all when neither threshold is written', async () => {
          config.set('moderation.thresholds', {});
          config.set('moderation.blur_thresholds', {});
          const pass = build({ answer: answerWith({ [detector]: 1 }) });
          const outcome = await pass.run(subject());
          expect(outcome.status).toBe('approved');
          expect(outcome.signals).toEqual([]);
          // And, the part that matters: no photograph was sent anywhere.
          expect(provider.callCount).toBe(0);
        });
      });
    }
  });

  describe('stolen_photo — the detector with no model behind it', () => {
    beforeEach(() => {
      config.set('moderation.thresholds', { stolen_photo: 1 });
    });

    it('fires when another owner already holds the same picture', async () => {
      matches.foreign.add('abcdef0123456789');
      const outcome = await build().run(subject());
      expect(outcome.status).toBe('pending');
      expect(outcome.signals.map((signal) => signal.key)).toEqual(['stolen_photo']);
    });

    it('does not fire for the same owner’s own re-use', async () => {
      // The lookup is what enforces this; the pass just asks it correctly.
      const outcome = await build().run(subject());
      expect(outcome.signals).toEqual([]);
      expect(matches.asked).toEqual([
        { hash: 'abcdef0123456789', ownerType: 'business', ownerId: OWNER },
      ]);
    });

    it('asks about the item’s own owner, never the uploader', async () => {
      await build().run(subject({ ownerType: 'profile', ownerId: OTHER_OWNER }));
      expect(matches.asked[0]).toEqual({
        hash: 'abcdef0123456789',
        ownerType: 'profile',
        ownerId: OTHER_OWNER,
      });
    });

    it('treats a failed lookup as no match, never as a match', async () => {
      matches.fail = true;
      matches.foreign.add('abcdef0123456789');
      // Failing the other way would accuse somebody because a database was
      // busy.
      expect((await build().run(subject())).signals).toEqual([]);
    });

    it('runs even with the vision half switched off entirely', async () => {
      flags.on = false;
      matches.foreign.add('abcdef0123456789');
      const pass = build();
      expect((await pass.run(subject())).status).toBe('pending');
      expect(provider.callCount).toBe(0);
    });

    it('is not overruled by a model that was asked to score it', async () => {
      // Nothing stops a prompt author listing `stolen_photo` among the things
      // the model scores, and the model cannot see the rest of the database.
      // A guess must not replace a fact, in either direction.
      matches.foreign.add('abcdef0123456789');
      config.set('moderation.blur_thresholds', { nudity: 0.5 });
      const outcome = await build({
        answer: answerWith({ nudity: 0.1, stolen_photo: 0 }),
      }).run(subject());
      expect(outcome.status).toBe('pending');
      expect(outcome.signals.map((signal) => signal.key)).toContain('stolen_photo');
    });

    it('does not invent a match a model claimed', async () => {
      config.set('moderation.blur_thresholds', { nudity: 0.5 });
      const outcome = await build({
        answer: answerWith({ nudity: 0.1, stolen_photo: 1 }),
      }).run(subject());
      expect(outcome.signals.map((signal) => signal.key)).not.toContain('stolen_photo');
    });

    it('is skipped for an item with no hash', async () => {
      matches.foreign.add('abcdef0123456789');
      await build().run(subject({ perceptualHash: null }));
      expect(matches.asked).toEqual([]);
    });
  });

  /* ------------------------------------------------- the four off-switches */

  describe('four independent reasons nothing is sent to a vendor', () => {
    beforeEach(() => {
      config.set('moderation.blur_thresholds', { nudity: 0.5 });
    });

    it('1 — no threshold written', async () => {
      config.set('moderation.blur_thresholds', {});
      await build({ answer: answerWith({ nudity: 1 }) }).run(subject());
      expect(provider.callCount).toBe(0);
    });

    it('2 — the media_ai_moderation flag is off', async () => {
      flags.on = false;
      const outcome = await build({ answer: answerWith({ nudity: 1 }) }).run(subject());
      expect(provider.callCount).toBe(0);
      expect(outcome.sensitive).toBe(false);
    });

    it('3 — ai.enabled is off', async () => {
      config.set('ai.enabled', false);
      await build({ answer: answerWith({ nudity: 1 }) }).run(subject());
      expect(provider.callCount).toBe(0);
    });

    it('4 — the prompt is not registered', async () => {
      const pass = build({ prompt: { key: 'something.else' } });
      const outcome = await pass.run(subject());
      // Unregistered is silence, not a queue: holding every upload because
      // nobody wrote a prompt would make a fresh deployment unusable.
      expect(outcome.status).toBe('approved');
      expect(provider.callCount).toBe(0);
    });

    it('an unreachable flag service resolves the flag off', async () => {
      flags.fail = true;
      await build({ answer: answerWith({ nudity: 1 }) }).run(subject());
      expect(provider.callCount).toBe(0);
    });
  });

  /* -------------------------------------------- what leaves the building */

  describe('what the vendor is shown', () => {
    beforeEach(() => {
      config.set('moderation.blur_thresholds', { nudity: 0.5 });
    });

    it('sends the derived variant and never reads the original', async () => {
      await build({ answer: answerWith({ nudity: 0.1 }) }).run(subject());
      expect(provider.callCount).toBe(1);
      const images = provider.chatRequests.at(-1)?.images ?? [];
      expect(images).toHaveLength(1);
      expect(images[0]?.data.toString()).toBe('derived pixels');
      // The original still carries its EXIF — on a profile photograph that can
      // be somebody's home address (ADR-098).
      expect(originalRead).toBe(false);
    });

    it('tells the model nothing about who uploaded it', async () => {
      await build({ answer: answerWith({ nudity: 0.1 }) }).run(subject());
      const prompt = provider.lastPrompt ?? '';
      expect(prompt).not.toContain(OWNER);
      expect(prompt).not.toContain(MEDIA_ID);
    });

    it('passes the caller’s own timeout down to the adapter', async () => {
      // The service measures the bound it has left off the clock; frozen, the
      // figure is the bound itself rather than the bound less a loaded machine's
      // millisecond (a 19 999 found at TASK-096).
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      onTestFinished(() => clock.mockRestore());
      config.set('moderation.media_timeout_ms', 1_500);
      await build({ answer: answerWith({ nudity: 0.1 }) }).run(subject());
      expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(1_500);
    });

    it('sends nothing when the variant is over the configured byte ceiling', async () => {
      config.set('moderation.media_vision_image', { maxWidth: 1_024, maxBytes: 10_000 });
      await build({ answer: answerWith({ nudity: 1 }) }).run(
        subject({
          readVariant: async () => ({
            data: Buffer.alloc(20_000),
            mimeType: 'image/webp',
            width: 800,
            height: 600,
          }),
        }),
      );
      expect(provider.callCount).toBe(0);
    });

    it('sends nothing for an item with no pixels at all', async () => {
      await build({ answer: answerWith({ nudity: 1 }) }).run(
        subject({ readVariant: async () => null }),
      );
      expect(provider.callCount).toBe(0);
    });

    it('never asks about audio', async () => {
      await build({ answer: answerWith({ nudity: 1 }) }).run(subject({ kind: 'audio' }));
      expect(provider.callCount).toBe(0);
    });
  });

  /* ------------------------------------------------------ failure shapes */

  describe('when the model cannot answer', () => {
    beforeEach(() => {
      config.set('moderation.thresholds', { nudity: 0.8 });
    });

    it('a chat row reached through vision() refuses, and nothing is held', async () => {
      // `AiService`'s rule, asserted here because this pipeline depends on it:
      // resolving a chat row would send a deployment's photographs to whichever
      // vendor it picked for chat.
      const outcome = await build({ prompt: { capability: 'chat' } }).run(subject());
      expect(outcome.status).toBe('approved');
      expect(provider.callCount).toBe(0);
    });

    it('prose instead of JSON leaves the item approved', async () => {
      const outcome = await build({ answer: 'It looks like a nice photo of a dog.' }).run(
        subject(),
      );
      expect(outcome.status).toBe('approved');
      expect(outcome.signals).toEqual([]);
    });

    it('a provider error leaves the item approved rather than queued', async () => {
      const outcome = await build({
        answer: answerWith({ nudity: 1 }),
        failWith: new Error('the vendor is down'),
      }).run(subject());
      expect(outcome.status).toBe('approved');
    });
  });

  /* ---------------------------------------- composition with the rules */

  describe('the deterministic half still runs first', () => {
    it('rejects previously-rejected bytes without asking a model', async () => {
      config.set('moderation.blur_thresholds', { nudity: 0.5 });
      rejected.rejected.add('c'.repeat(64));
      const outcome = await build({ answer: answerWith({ nudity: 0 }) }).run(subject());
      expect(outcome.status).toBe('rejected');
      // Money not spent on a foregone conclusion.
      expect(provider.callCount).toBe(0);
    });

    it('honours moderation.media_review_required without asking a model', async () => {
      config.set('moderation.media_review_required', true);
      config.set('moderation.blur_thresholds', { nudity: 0.5 });
      const outcome = await build({ answer: answerWith({ nudity: 0 }) }).run(subject());
      expect(outcome.status).toBe('pending');
      expect(provider.callCount).toBe(0);
    });

    it('keeps the rules’ own signals beside the detectors’', async () => {
      config.set('moderation.blur_thresholds', { nudity: 0.5 });
      const outcome = await build({ answer: answerWith({ nudity: 0.9 }) }).run(subject());
      expect(outcome.signals.map((signal) => signal.key)).toEqual(['nudity']);
      expect(outcome.status).toBe('approved');
    });
  });

  /* ------------------------------------------------------------- labels */

  describe('classification labels (§17’s dish classification)', () => {
    beforeEach(() => {
      config.set('moderation.blur_thresholds', { nudity: 0.5 });
    });

    it('keeps the labels the model named, normalised', async () => {
      const outcome = await build({
        answer: answerWith({ nudity: 0.1 }, ['Ramen', 'street food']),
      }).run(subject());
      expect(outcome.labels).toEqual(['ramen', 'street_food']);
    });

    it('drops prose a model offered as a label', async () => {
      const outcome = await build({
        answer: answerWith({ nudity: 0.1 }, ['a lovely plate of pasta!']),
      }).run(subject());
      expect(outcome.labels).toBeUndefined();
    });
  });
});
