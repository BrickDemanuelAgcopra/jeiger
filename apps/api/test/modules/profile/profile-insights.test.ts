/**
 * P84c · `PROF-4`'s AI half — profile guidance, photo feedback and Best Photo,
 * against the acceptance line this task states: **a mocked-provider test and a
 * quota test for each feature, and the kill switch disables all.**
 *
 * The provider is mocked through the **real** `AiService`, the P84a rule, and
 * here three of the claims below are about the engine rather than the caller:
 * that a boolean capability is asked with `consume: true` and spends nothing,
 * that a `chat` row reached through `vision()` is `unknown_prompt`, and that
 * `ai.max_images_per_call` refuses rather than truncating. A fake port would
 * assert against the fake.
 *
 * The claims with the most riding on them are the **grounding** ones. This is
 * the first feature that sends somebody's photographs to a vendor, and the
 * first that sends any of their own prose; what stops it sending more than that
 * is not the prompt template but the variables the service builds, so the tests
 * read `provider.lastPrompt` and `provider.chatRequests` directly.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { ProfileInsightsService } from '../../../src/modules/profile/insights/profile-insights.service.js';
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

const ALICE = 'aaaaaaaa-8484-4844-8844-848484848484';
const PHOTO_A = '11111111-8484-4844-8844-848484848484';
const PHOTO_B = '22222222-8484-4844-8844-848484848484';
const PHOTO_C = '33333333-8484-4844-8844-848484848484';

/** What a bio says, and what a test asserts never leaves without it. */
const BIO = 'I fix bicycles and make very average bread.';
/** A value of a sensitive field. Nothing may ever put this in a prompt. */
const ORIENTATION = 'a-secret-nobody-asked-to-share';

const GUIDANCE_ANSWER = JSON.stringify({
  tips: [
    { area: 'bio', text: 'Say which bread. "Average" undersells you.' },
    { area: 'field.interests', text: 'Pick three interests you would actually talk about.' },
    { area: 'field.invented', text: 'A field this profile does not have.' },
  ],
});

const PHOTO_ANSWER = JSON.stringify({
  best: 'I2',
  why: 'It is the only one where your face is lit and you are looking at the camera.',
  notes: [
    { photo: 'I1', text: 'Sunglasses hide the half of your face people read first.' },
    { photo: 'I9', text: 'A photo that was never offered.' },
  ],
});

function guidancePrompt(overrides: Record<string, unknown> = {}) {
  return promptRow({
    key: 'profile.guidance',
    // A **real** key, unlike P84b's two: a person with an account triggers
    // this and §29's matrix sells exactly `photo.insights`.
    featureKey: 'photo.insights',
    template: 'Bio: {{bio}}\nCompletion {{completionPct}}%\nAreas:\n{{areas}}\nAt most {{tipMax}}.',
    ...overrides,
  } as never);
}

function photoPrompt(overrides: Record<string, unknown> = {}) {
  return promptRow({
    key: 'profile.photo_insights',
    featureKey: 'photo.insights',
    capability: 'vision',
    template: 'The {{photoCount}} images below are, in order, {{tags}}. Pick the best.',
    ...overrides,
  } as never);
}

/** `ProfileService`, answering one completion. */
class FakeProfiles {
  elements = [
    { key: 'bio', complete: true, weight: 1 },
    { key: 'photo', complete: true, weight: 1 },
    { key: 'field.interests', complete: false, weight: 1 },
    { key: 'field.orientation', complete: true, weight: 1 },
  ];

  async recompute(): Promise<unknown> {
    return { pct: 60, elements: this.elements, missingRequired: [] };
  }
}

/** `MEDIA_PIXELS`, handing over bytes that never touched a network. */
class FakePixels {
  readonly asked: { ownerId: string; ids: readonly string[] }[] = [];
  available = new Set([PHOTO_A, PHOTO_B, PHOTO_C]);

  async bytesFor(
    _ownerType: string,
    ownerId: string,
    mediaIds: readonly string[],
  ): Promise<Map<string, unknown>> {
    this.asked.push({ ownerId, ids: [...mediaIds] });
    return new Map(
      mediaIds
        .filter((id) => this.available.has(id))
        .map((id) => [
          id,
          {
            mediaId: id,
            data: Buffer.from(`pixels:${id}`),
            mimeType: 'image/webp',
            width: 800,
            height: 1_000,
          },
        ]),
    );
  }
}

describe('PROF-4’s AI half (P84c)', () => {
  let provider: FakeAiProvider;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;
  let pixels: FakePixels;
  let profiles: FakeProfiles;
  let mediaIds: string[];

  const build = (options: { answer?: string; prompt?: Record<string, unknown> } = {}) => {
    provider = new FakeAiProvider({
      answer: options.answer ?? GUIDANCE_ANSWER,
      capabilities: ['chat', 'vision'],
    });
    const ai = new AiService(
      new FakePromptStore([guidancePrompt(options.prompt), photoPrompt(options.prompt)]) as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      new FakeUsageService() as never,
      config as never,
      entitlements as never,
      openIntegrationGate(),
    );

    return new ProfileInsightsService(
      profiles as never,
      { find: async () => ({ bio: BIO, displayName: 'Ada' }) } as never,
      {
        forCountry: async () => [
          { key: 'interests', label: 'Interests' },
          { key: 'orientation', label: 'Sexual orientation', value: ORIENTATION },
        ],
      } as never,
      config as never,
      { profileMediaIds: async () => mediaIds } as never,
      ai,
      pixels as never,
    );
  };

  beforeEach(() => {
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
    pixels = new FakePixels();
    profiles = new FakeProfiles();
    mediaIds = [PHOTO_A, PHOTO_B, PHOTO_C];
  });

  /* ------------------------------------------------------------- guidance */

  describe('profile guidance', () => {
    it('answers a tip per area the model named, in the model’s order', async () => {
      const guidance = await build().guidance({ userId: ALICE });

      expect(guidance.available).toBe(true);
      expect(guidance.tips.map((tip) => tip.area)).toEqual(['bio', 'field.interests']);
      expect(guidance.tips[0]?.text).toContain('Say which bread');
    });

    it('drops a tip about an area this profile does not have', async () => {
      const guidance = await build().guidance({ userId: ALICE });

      // ADR-096 §4 for the third time: an invented area reads exactly like a
      // real one, and a surface would render a heading nothing sits under.
      expect(guidance.tips.map((tip) => tip.area)).not.toContain('field.invented');
    });

    it('labels each tip with the platform’s own name for the area, not the model’s', async () => {
      const guidance = await build().guidance({ userId: ALICE });

      // P84b's `products.name` rule. The model wrote no labels at all, and a
      // surface that let it would show "Your Bio Blurb" over a field the
      // profile form calls "Bio".
      expect(guidance.tips.map((tip) => tip.label)).toEqual(['Bio', 'Interests']);
    });

    it('is unavailable when every area the model named was invented', async () => {
      const service = build({
        answer: JSON.stringify({ tips: [{ area: 'field.x', text: 'no' }] }),
      });

      expect(await service.guidance({ userId: ALICE })).toEqual({ available: false, tips: [] });
    });

    it('is unavailable for prose instead of JSON', async () => {
      const service = build({ answer: 'Sure! Here are some tips for your profile.' });

      expect(await service.guidance({ userId: ALICE })).toEqual({ available: false, tips: [] });
    });

    it('sends the bio and the area keys, and no answer’s value', async () => {
      await build().guidance({ userId: ALICE });

      // The bio is the one free-text value that travels: it is what the advice
      // is about and it is already public on the profile.
      expect(provider.lastPrompt).toContain(BIO);
      expect(provider.lastPrompt).toContain('field.interests');
      // And nothing else about the person. `orientation` is one of
      // `SENSITIVE_PROFILE_FIELD_KEYS`; "advise me on my profile" is not
      // consent to send what it holds to a vendor.
      expect(provider.lastPrompt).not.toContain(ORIENTATION);
      expect(provider.lastPrompt).not.toContain('Ada');
      expect(provider.lastPrompt).not.toContain(ALICE);
    });

    it('bounds the provider call with its own timeout', async () => {
      // The service measures the bound it has left off the clock; frozen, the
      // figure is the bound itself rather than the bound less a loaded machine's
      // millisecond (a 19 999 found at TASK-096).
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      onTestFinished(() => clock.mockRestore());
      await build().guidance({ userId: ALICE });

      expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(12_000);
    });
  });

  /* --------------------------------------------------------- photo feedback */

  describe('photo feedback and Best Photo', () => {
    const askPhotos = async (options?: { answer?: string; prompt?: Record<string, unknown> }) =>
      build({ answer: options?.answer ?? PHOTO_ANSWER, ...options }).photoInsights({
        userId: ALICE,
      });

    it('picks a photo this account actually owns, and says why', async () => {
      const insights = await askPhotos();

      expect(insights.available).toBe(true);
      // `I2` is the second image sent, which is `PHOTO_B`. Tag and array are
      // built in one loop precisely so that cannot come apart.
      expect(insights.best).toEqual({
        mediaId: PHOTO_B,
        why: expect.stringContaining('lit') as unknown as string,
      });
    });

    it('drops a note about a photo that was never offered', async () => {
      const insights = await askPhotos();

      expect(insights.notes.map((note) => note.mediaId)).toEqual([PHOTO_A]);
    });

    it('sends one image per tag, in the order the tags name', async () => {
      await askPhotos();

      const request = provider.chatRequests.at(-1);
      expect(request?.images?.map((image) => image.data.toString())).toEqual([
        `pixels:${PHOTO_A}`,
        `pixels:${PHOTO_B}`,
        `pixels:${PHOTO_C}`,
      ]);
      expect(provider.lastPrompt).toContain('I1, I2, I3');
    });

    it('skips a photo whose bytes could not be read, and renumbers the rest', async () => {
      pixels.available.delete(PHOTO_B);
      const insights = await askPhotos();

      // `I2` now stands for the third photo, because the tags are built from
      // what actually travelled rather than from what was asked for. A tag that
      // named an image the model never saw is the one failure the whole scheme
      // exists to prevent.
      expect(provider.lastPrompt).toContain('I1, I2');
      expect(insights.best?.mediaId).toBe(PHOTO_C);
    });

    it('answers unavailable when the account has no photographs', async () => {
      mediaIds = [];
      const insights = await askPhotos();

      expect(insights).toEqual({ available: false, best: null, notes: [] });
      // Refused before spending: a model asked to rank nothing answers something.
      expect(provider.callCount).toBe(0);
    });

    it('answers unavailable when `profile.photo_insights_max` is zero', async () => {
      config.set('profile.photo_insights_max', 0);
      const insights = await askPhotos();

      // The lever that offers written guidance and not photo feedback, without
      // touching the flag both share.
      expect(insights).toEqual({ available: false, best: null, notes: [] });
      expect(provider.callCount).toBe(0);
      expect(pixels.asked).toEqual([]);
    });

    it('never asks for more photographs than the config row allows', async () => {
      config.set('profile.photo_insights_max', 2);
      await askPhotos();

      expect(pixels.asked.at(-1)?.ids).toEqual([PHOTO_A, PHOTO_B]);
    });

    it('asks the pixel port only for this account’s own items', async () => {
      await askPhotos();

      expect(pixels.asked.at(-1)?.ownerId).toBe(ALICE);
    });

    it('drops a best photo the model picked without saying why', async () => {
      const insights = await askPhotos({
        answer: JSON.stringify({ best: 'I1', notes: [{ photo: 'I2', text: 'Nice hat.' }] }),
      });

      // "This one" is not feedback, and `PROF-4` sells the feedback.
      expect(insights.best).toBeNull();
      expect(insights.notes).toHaveLength(1);
    });

    it('is unavailable when neither half survived', async () => {
      const insights = await askPhotos({
        answer: JSON.stringify({ best: 'I7', why: 'x', notes: [{ photo: 'I8', text: 'y' }] }),
      });

      expect(insights).toEqual({ available: false, best: null, notes: [] });
    });

    it('refuses a chat prompt reached through `vision()`', async () => {
      // The row's capability picks the provider, so resolving a chat row here
      // would send somebody's photographs to whichever vendor this deployment
      // chose for text. `unknown_prompt` is literally true and names the remedy.
      const insights = await askPhotos({ prompt: { capability: 'chat' } });

      expect(insights).toEqual({ available: false, best: null, notes: [] });
      expect(provider.callCount).toBe(0);
    });

    it('refuses rather than truncating over `ai.max_images_per_call`', async () => {
      config.set('ai.max_images_per_call', 2);
      const insights = await askPhotos();

      // Sending the first two would ask a model about `I3`, which it never saw.
      expect(insights).toEqual({ available: false, best: null, notes: [] });
      expect(provider.callCount).toBe(0);
    });

    it('bounds the provider call with its own timeout', async () => {
      // The service measures the bound it has left off the clock; frozen, the
      // figure is the bound itself rather than the bound less a loaded machine's
      // millisecond (a 19 999 found at TASK-096).
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      onTestFinished(() => clock.mockRestore());
      await askPhotos();

      expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(20_000);
    });
  });

  /* ------------------------------------------------ the quota and the switch */

  describe('the gate', () => {
    it('asks `can()` for `photo.insights` and spends nothing, because it is a boolean', async () => {
      await build().guidance({ userId: ALICE });

      // No `consume: false`, unlike the two event features: `RequiresGuard`
      // spent nothing for a boolean, so there is no receipt to hold. The
      // `gift.send` arrangement.
      expect(entitlements.asked).toEqual([{ featureKey: 'photo.insights', consume: true }]);
    });

    it('answers unavailable when `can()` refuses, and reaches no vendor', async () => {
      entitlements.deny('plan');

      expect(await build().guidance({ userId: ALICE })).toEqual({ available: false, tips: [] });
      expect(provider.callCount).toBe(0);
    });

    it('still refuses at the prompt’s own daily limit', async () => {
      const service = build({ prompt: { dailyLimit: 0 } });

      expect(await service.guidance({ userId: ALICE })).toEqual({ available: false, tips: [] });
      expect(provider.callCount).toBe(0);
    });

    it('is disabled by `ai.enabled`, before anything reaches the vendor', async () => {
      config.set('ai.enabled', false);
      const service = build();

      expect(await service.guidance({ userId: ALICE })).toEqual({ available: false, tips: [] });
      expect(await service.photoInsights({ userId: ALICE })).toEqual({
        available: false,
        best: null,
        notes: [],
      });
      // A switch that refuses after the vendor has been paid is not a switch.
      expect(provider.callCount).toBe(0);
      expect(entitlements.asked).toEqual([]);
    });

    it('is unavailable with no prompt registered, before `can()` spends anything', async () => {
      config.set('profile.guidance_prompt_key', 'profile.not_written_yet');

      expect(await build().guidance({ userId: ALICE })).toEqual({ available: false, tips: [] });
      expect(entitlements.asked).toEqual([]);
      expect(provider.callCount).toBe(0);
    });
  });
});
