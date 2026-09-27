/**
 * P84b · the business digest, and the acceptance criterion this task's line
 * states: **a mocked-provider test and a quota test for each feature, and the
 * kill switch disables all.**
 *
 * The provider is mocked through the **real** `AiService`, the P84a rule:
 * three of the claims below are about the engine's behaviour rather than the
 * caller's — whether a prompt with no feature key reaches `can()` at all,
 * whether the prompt's own daily limit still bites, and whether anything
 * reaches a vendor once the switch is off — and a fake port would assert
 * against the fake.
 *
 * **The quota claim is different from P84a's and that is the point.** The two
 * event routes are gated by `event.ai_generate`, a quota §29 sells, so the
 * question there was who spends the unit. Nothing sells a business summary,
 * and this runs in `api-worker` with **no account at all** — so a feature key
 * on the prompt row would not restrict the feature, it would refuse every
 * rebuild at `can()`'s `plan` step. The prompt carries none, `can()` is never
 * asked, and what bounds the spend instead is asserted here: the flag, the
 * refresh rule, and `ai_prompts.daily_limit` counted against one bucket.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { BusinessDigestService } from '../../../src/modules/business/digest/business-digest.service.js';
import type { BusinessDigestRow } from '../../../src/modules/business/digest/business-digest.entity.js';
import {
  FakeAiProvider,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from '../ai/support/ai-fakes.js';
import { BUSINESS, FakeConfigStore, businessRow } from './support/fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

const REVIEW_A = '11111111-1111-4111-8111-111111111111';
const REVIEW_B = '22222222-2222-4222-8222-222222222222';
const PRODUCT_A = '33333333-3333-4333-8333-333333333333';

const ANSWER = JSON.stringify({
  summary: 'A wood-fired pizzeria regulars keep coming back to.',
  summaryCitations: ['R1', 'L1'],
  highlights: [{ text: 'the sourdough base', source: 'R1' }],
  offerings: [{ product: 'P1', why: 'Named in most of the reviews.' }],
});

/** The row an administrator writes for `business.ai_digest_prompt_key`. */
function digestPrompt(overrides: Record<string, unknown> = {}) {
  return promptRow({
    key: 'business.digest',
    // **No feature key.** See the header — this is the seam the family needed.
    featureKey: null,
    template:
      'Summarise {{businessName}}. Listing: {{listing}}. Reviews: {{reviews}}. ' +
      'Products: {{products}}. At most {{summaryMax}} characters, {{highlightMax}} highlights ' +
      'and {{offeringMax}} offerings.',
    ...overrides,
  } as never);
}

class FakeFlags {
  on = true;
  readonly asked: string[] = [];
  async isOn(key: string): Promise<boolean> {
    this.asked.push(key);
    return this.on;
  }
}

class FakeDigestStore {
  rows = new Map<string, BusinessDigestRow>();
  readonly removed: string[] = [];

  async findOne(businessId: string): Promise<BusinessDigestRow | null> {
    return this.rows.get(businessId) ?? null;
  }
  async findMany(ids: readonly string[]): Promise<Map<string, BusinessDigestRow>> {
    return new Map(ids.flatMap((id) => (this.rows.has(id) ? [[id, this.rows.get(id)!]] : [])));
  }
  async replace(row: BusinessDigestRow): Promise<void> {
    this.rows.set(row.businessId, row);
  }
  async remove(businessId: string): Promise<void> {
    this.removed.push(businessId);
    this.rows.delete(businessId);
  }
  async oldestDigests(limit: number): Promise<BusinessDigestRow[]> {
    return [...this.rows.values()]
      .toSorted((left, right) => left.generatedAt.getTime() - right.generatedAt.getTime())
      .slice(0, limit);
  }
}

const NOW = new Date('2026-09-20T10:00:00.000Z');

describe('BusinessDigestService', () => {
  let provider: FakeAiProvider;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;
  let flags: FakeFlags;
  let store: FakeDigestStore;
  let reviewCount: number;
  let excerptsThrow: Error | null;
  let service: BusinessDigestService;

  const build = (
    options: { answer?: string; prompt?: Record<string, unknown>; status?: string } = {},
  ) => {
    provider = new FakeAiProvider({ answer: options.answer ?? ANSWER });
    const ai = new AiService(
      new FakePromptStore([digestPrompt(options.prompt)]) as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      new FakeUsageService() as never,
      config as never,
      entitlements as never,
      openIntegrationGate(),
    );

    return new BusinessDigestService(
      store as never,
      {
        findById: async () =>
          businessRow({ id: BUSINESS, status: (options.status ?? 'published') as never }),
      } as never,
      {
        facts: async () =>
          new Map([[BUSINESS, { businessId: BUSINESS, country: 'GB', categoryIds: [] }]]),
        grounding: async () => ({
          name: "Joe's Pizzeria",
          description: 'A neighbourhood wood-fired place.',
          specialties: ['pizza'],
          history: null,
          highlights: [],
          priceLevel: 2,
          address: null,
          attributes: [],
          hours: ['Mon 12:00–22:00'],
        }),
      } as never,
      {
        list: async () => ({
          items: [{ id: PRODUCT_A, name: 'Margherita' }],
          total: 1,
        }),
      } as never,
      config as never,
      flags as never,
      { aggregateFor: async () => ({ rating: 4.5, reviewCount, displayed: true }) } as never,
      ai,
      {
        excerptsFor: async () => {
          if (excerptsThrow !== null) throw excerptsThrow;
          return [
            { reviewId: REVIEW_A, text: 'The sourdough base is the best in town.' },
            { reviewId: REVIEW_B, text: 'Friendly, quick, and the room is tiny.' },
          ];
        },
      } as never,
    );
  };

  beforeEach(() => {
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
    flags = new FakeFlags();
    store = new FakeDigestStore();
    reviewCount = 40;
    excerptsThrow = null;
    service = build();
  });

  /* ------------------------------------------------- the mocked provider */

  it('writes a digest whose every part resolves to something it was shown', async () => {
    expect(await service.rebuild(BUSINESS, NOW)).toBe('written');

    const row = store.rows.get(BUSINESS);
    expect(row?.summary).toBe('A wood-fired pizzeria regulars keep coming back to.');
    expect(row?.highlights).toEqual([{ text: 'the sourdough base', reviewId: REVIEW_A }]);
    expect(row?.offerings).toEqual([
      { productId: PRODUCT_A, name: 'Margherita', why: 'Named in most of the reviews.' },
    ]);
    // Provenance: which prompt wrote it, and how many reviews it had seen —
    // the second is half of the next rebuild's decision.
    expect(row?.promptKey).toBe('business.digest');
    expect(row?.sourceReviewCount).toBe(40);
    expect(row?.generatedAt).toEqual(NOW);
  });

  it('shows the model the reviews under the tags it is asked to cite', async () => {
    await service.rebuild(BUSINESS, NOW);

    // `R1` must be beside the words `R1` stands for, or a resolved citation
    // points at a review the highlight did not come from.
    expect(provider.lastPrompt).toContain('[R1] The sourdough base is the best in town.');
    expect(provider.lastPrompt).toContain('[P1] Margherita');
  });

  it('never sends a review author, an id or anything about a person', async () => {
    await service.rebuild(BUSINESS, NOW);

    expect(provider.lastPrompt).not.toContain(REVIEW_A);
    expect(provider.lastPrompt).not.toContain(REVIEW_B);
  });

  it('bounds the provider call, and bounds it above P84a’s synchronous callers', async () => {
    // The service measures the bound it has left off the clock; frozen, the
    // figure is the bound itself rather than the bound less a loaded machine's
    // millisecond (a 19 999 found at TASK-096).
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    onTestFinished(() => clock.mockRestore());
    await service.rebuild(BUSINESS, NOW);

    // Thirty seconds, not eight: nobody is holding an HTTP request open for
    // this, so the bound is about a worker slot rather than a person.
    expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(30_000);
  });

  /* ------------------------------------------------------------ the gates */

  it('reaches no vendor at all when the kill switch is off', async () => {
    config.set('ai.enabled', false);

    expect(await service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    // A switch that refuses after the vendor has been paid is not a switch.
    expect(provider.callCount).toBe(0);
    expect(store.rows.size).toBe(0);
  });

  it('reaches no vendor when the flag is off', async () => {
    flags.on = false;

    expect(await service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    expect(flags.asked).toContain('ai_business_digest');
    expect(provider.callCount).toBe(0);
  });

  it('asks `can()` nothing, because there is no account and nothing sells this', async () => {
    await service.rebuild(BUSINESS, NOW);

    // The seam finding stated as a test: with `feature_key` null the engine
    // skips gate 3 entirely. A key here would refuse every rebuild at `plan`
    // rather than gate anything (q543).
    expect(entitlements.asked).toEqual([]);
    expect(provider.callCount).toBe(1);
  });

  it('still refuses at the prompt’s own daily limit — the cost ceiling that remains', async () => {
    // `daily_limit` is what bounds an unattended caller: with no account it is
    // counted against one bucket per prompt, which is exactly right for a job.
    service = build({ prompt: { dailyLimit: 0 } });

    expect(await service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    expect(provider.callCount).toBe(0);
  });

  it('refuses an unregistered prompt before anything is spent', async () => {
    config.set('business.ai_digest_prompt_key', 'business.not_written_yet');

    expect(await service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    expect(provider.callCount).toBe(0);
  });

  it('withdraws rather than rebuilds when a listing stops being published', async () => {
    await service.rebuild(BUSINESS, NOW);
    expect(store.rows.size).toBe(1);

    // Two reasons it is taken down rather than left alone: it would go live
    // again the moment the listing did, months old and unreviewed; and a row
    // that can never be rebuilt would sit at the head of the sweep's
    // "oldest first" queue for ever, spending a nightly slot on nothing.
    service = build({ status: 'suspended' });
    const before = provider.callCount;

    expect(await service.rebuild(BUSINESS, NOW)).toBe('withdrawn');
    expect(store.rows.size).toBe(0);
    expect(provider.callCount).toBe(before);
  });

  it('writes nothing for a listing that was never published', async () => {
    service = build({ status: 'draft' });

    expect(await service.rebuild(BUSINESS, NOW)).toBe('withdrawn');
    expect(store.rows.size).toBe(0);
    expect(provider.callCount).toBe(0);
  });

  /* -------------------------------------------------- the refresh decision */

  it('spends nothing on a listing whose digest is still fresh', async () => {
    await service.rebuild(BUSINESS, NOW);
    const before = provider.callCount;

    const soon = new Date(NOW.getTime() + 60 * 60 * 1_000);
    expect(await service.rebuild(BUSINESS, soon)).toBe('kept');
    expect(provider.callCount).toBe(before);
  });

  it('withdraws a digest whose reviews have gone, without asking a model', async () => {
    await service.rebuild(BUSINESS, NOW);
    reviewCount = 1;

    const later = new Date(NOW.getTime() + 400 * 3_600_000);
    const before = provider.callCount;
    expect(await service.rebuild(BUSINESS, later)).toBe('withdrawn');
    expect(store.removed).toEqual([BUSINESS]);
    expect(provider.callCount).toBe(before);
  });

  it('writes nothing for a listing with too few reviews to summarise', async () => {
    reviewCount = 2;

    expect(await service.rebuild(BUSINESS, NOW)).toBe('kept');
    expect(provider.callCount).toBe(0);
  });

  /* --------------------------------------------------------- the failures */

  it('stores nothing when the model answers prose', async () => {
    service = build({ answer: 'Sure! Here is a summary of the bakery.' });

    expect(await service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    expect(store.rows.size).toBe(0);
  });

  it('stores nothing when every part the model named was invented', async () => {
    service = build({
      answer: JSON.stringify({
        summary: 'A wonderful place.',
        summaryCitations: ['R9'],
        highlights: [{ text: 'the pastries', source: 'R9' }],
        offerings: [{ product: 'P9', why: 'A house speciality.' }],
      }),
    });

    expect(await service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    expect(store.rows.size).toBe(0);
  });

  it('throws rather than summarising nothing when the reviews cannot be read', async () => {
    // A digest built from a hollow read would summarise nothing with the
    // confidence of a summary of everything. The job retries instead.
    excerptsThrow = new Error('review store unreachable');

    await expect(service.rebuild(BUSINESS, NOW)).rejects.toThrow('review store unreachable');
    expect(provider.callCount).toBe(0);
  });

  /* -------------------------------------------------------- the read path */

  it('renders nothing while the kill switch is off, whatever is stored', async () => {
    await service.rebuild(BUSINESS, NOW);
    expect(await service.digestFor(BUSINESS)).not.toBeNull();

    config.set('ai.enabled', false);
    // The whole difference from P83a's rule about *people's* words: a
    // paragraph a model wrote is what an operator turning AI off means to stop
    // seeing. The row survives — turning it back on brings it back.
    expect(await service.digestFor(BUSINESS)).toBeNull();
    expect(store.rows.size).toBe(1);

    config.set('ai.enabled', true);
    flags.on = false;
    expect(await service.digestFor(BUSINESS)).toBeNull();
  });

  it('answers a map of the listings that have one, in one read', async () => {
    await service.rebuild(BUSINESS, NOW);

    const found = await service.digestsFor([BUSINESS, PRODUCT_A]);
    expect(found.size).toBe(1);
    expect(found.get(BUSINESS)?.summary).toBe(
      'A wood-fired pizzeria regulars keep coming back to.',
    );
  });

  /* ------------------------------------------------------------ the sweep */

  it('sweeps the oldest digests and calls exactly what the listener calls', async () => {
    await service.rebuild(BUSINESS, NOW);
    reviewCount = 80;

    const later = new Date(NOW.getTime() + 400 * 3_600_000);
    expect(await service.sweep(later, 10)).toEqual({ written: 1, withdrawn: 0 });
    expect(store.rows.get(BUSINESS)?.sourceReviewCount).toBe(80);
  });

  it('spends nothing when the sweep’s ceiling is zero', async () => {
    await service.rebuild(BUSINESS, NOW);
    const before = provider.callCount;

    expect(await service.sweep(NOW, 0)).toEqual({ written: 0, withdrawn: 0 });
    expect(provider.callCount).toBe(before);
  });
});
