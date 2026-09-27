/**
 * `BusinessDigestService` — the gates and degradations `business-digest.test.ts`
 * does not reach (P84 · `AI-2`).
 *
 * Driven through a small `AiEnginePort` stand-in rather than the real engine,
 * so each "no digest" path is one switch: no engine, no excerpts port, a
 * listing with no grounding, no reviews to cite, an engine that refuses or
 * runs past its bound. None of them may write a row or throw at a caller.
 */

import { describe, expect, it, vi } from 'vitest';

import type { BusinessDigestRow } from '../../../src/modules/business/digest/business-digest.entity.js';
import { BusinessDigestService } from '../../../src/modules/business/digest/business-digest.service.js';
import { BUSINESS, FakeConfigStore, businessRow } from './support/fakes.js';

const REVIEW = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-09-20T10:00:00.000Z');

const ANSWER = JSON.stringify({
  summary: 'A friendly neighbourhood bakery.',
  summaryCitations: ['R1'],
  highlights: [{ text: 'the bread', source: 'R1' }],
  offerings: [],
});

class DigestStore {
  rows = new Map<string, BusinessDigestRow>();
  failFind = false;

  async findOne(id: string) {
    return this.rows.get(id) ?? null;
  }
  async findMany(ids: readonly string[]) {
    if (this.failFind) throw new Error('db down');
    return new Map(ids.flatMap((id) => (this.rows.has(id) ? [[id, this.rows.get(id)!]] : [])));
  }
  async replace(row: BusinessDigestRow) {
    this.rows.set(row.businessId, row);
  }
  async remove(id: string) {
    this.rows.delete(id);
  }
  async oldestDigests(limit: number) {
    return [...this.rows.values()].slice(0, limit);
  }
}

interface Options {
  region?: string | null;
  flag?: boolean;
  aiEnabled?: boolean;
  engine?: 'none' | 'answer' | 'refuse' | 'hang' | 'prose';
  excerpts?: 'none' | 'empty' | 'some';
  grounding?: boolean;
  products?: 'some' | 'none' | 'throw';
  reviewCount?: number;
  config?: Record<string, unknown>;
}

function build(options: Options = {}) {
  const store = new DigestStore();
  const config = new FakeConfigStore({
    'ai.enabled': options.aiEnabled ?? true,
    ...options.config,
  });
  const runs: { variables: Record<string, string>; context: unknown }[] = [];
  const engine =
    options.engine === 'none'
      ? null
      : {
          isEnabled: async () => options.aiEnabled ?? true,
          run: async (_key: string, variables: Record<string, string>, context: unknown) => {
            runs.push({ variables, context });
            if (options.engine === 'refuse') throw new Error('refused');
            if (options.engine === 'hang') return new Promise(() => undefined);
            return {
              text: options.engine === 'prose' ? 'Sure! Here you go.' : ANSWER,
              promptKey: 'business.digest',
              promptVersion: 1,
              model: 'test-model',
            };
          },
        };
  const excerpts =
    options.excerpts === 'none'
      ? null
      : {
          excerptsFor: async () =>
            options.excerpts === 'empty'
              ? []
              : [{ reviewId: REVIEW, text: '  The   bread is superb.  ' }],
        };
  const service = new BusinessDigestService(
    store as never,
    { findById: async () => businessRow() } as never,
    {
      facts: async () =>
        new Map([
          [
            BUSINESS,
            { businessId: BUSINESS, country: options.region === undefined ? 'GB' : options.region },
          ],
        ]),
      grounding: async () =>
        options.grounding === false
          ? null
          : {
              name: 'Joe',
              description: null,
              specialties: [],
              history: 'Founded long ago',
              highlights: ['wifi'],
              priceLevel: 3,
              address: null,
              attributes: [{ label: 'Parking', value: 'Yes' }],
              hours: [],
            },
    } as never,
    {
      list: async () => {
        if (options.products === 'throw') throw new Error('products down');
        return {
          items: options.products === 'none' ? [] : [{ id: 'p', name: 'Loaf' }],
          total: 1,
        };
      },
    } as never,
    config as never,
    { isOn: async () => options.flag ?? true } as never,
    {
      aggregateFor: async () => ({
        rating: 4,
        reviewCount: options.reviewCount ?? 40,
        displayed: true,
      }),
    } as never,
    engine as never,
    excerpts as never,
  );
  return { store, service, runs };
}

describe('reading', () => {
  it('reads nothing for no ids, and a stored digest when both gates are open', async () => {
    const h = build();
    expect((await h.service.digestsFor([])).size).toBe(0);
    await h.service.rebuild(BUSINESS, NOW);
    expect((await h.service.digestFor(BUSINESS))?.summary).toBe('A friendly neighbourhood bakery.');
    expect(await h.service.digestFor('other')).toBeNull();
  });

  it('answers nothing with the flag or the kill switch off, and nothing on a failed read', async () => {
    const flagOff = build({ flag: false });
    expect(await flagOff.service.digestFor(BUSINESS)).toBeNull();

    const killed = build({ aiEnabled: false });
    expect(await killed.service.digestFor(BUSINESS)).toBeNull();

    const broken = build();
    broken.store.failFind = true;
    expect(await broken.service.digestFor(BUSINESS)).toBeNull();
  });
});

describe('rebuilding', () => {
  it('writes a digest for a listing with no region, telling the model no country', async () => {
    const h = build({ region: null, products: 'none' });
    expect(await h.service.rebuild(BUSINESS, NOW)).toBe('written');
    expect(h.runs[0]?.context).toEqual({});
    expect(h.runs[0]?.variables.products).toBe('(this business has no products listed)');
    expect(h.runs[0]?.variables.reviews).toBe('[R1] The bread is superb.');
    expect(h.runs[0]?.variables.listing).toContain('Price level: $$$');
    expect(h.runs[0]?.variables.listing).toContain('Founded long ago');
  });

  it('keeps writing when the product read fails, with no offerings', async () => {
    const h = build({ products: 'throw' });
    expect(await h.service.rebuild(BUSINESS, NOW)).toBe('written');
  });

  it('is unavailable with no engine, no excerpts port, or the engine switched off', async () => {
    expect(await build({ engine: 'none' }).service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    expect(await build({ excerpts: 'none' }).service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    const disabled = build();
    const engineOff = new BusinessDigestService(
      disabled.store as never,
      { findById: async () => businessRow() } as never,
      { facts: async () => new Map() } as never,
      {} as never,
      new FakeConfigStore() as never,
      { isOn: async () => true } as never,
      {} as never,
      { isEnabled: async () => false, run: async () => ({}) } as never,
      { excerptsFor: async () => [] } as never,
    );
    expect(await engineOff.rebuild(BUSINESS, NOW)).toBe('unavailable');
  });

  it('is unavailable with no grounding, nothing to cite, or no review candidates asked for', async () => {
    expect(await build({ grounding: false }).service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    expect(await build({ excerpts: 'empty' }).service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    expect(
      await build({
        config: { 'business.ai_digest_grounding': { reviews: 0, products: 0, excerpt: 100 } },
      }).service.rebuild(BUSINESS, NOW),
    ).toBe('unavailable');
  });

  it('is unavailable when the engine refuses or answers prose, and writes nothing', async () => {
    const refused = build({ engine: 'refuse' });
    expect(await refused.service.rebuild(BUSINESS, NOW)).toBe('unavailable');
    expect(refused.store.rows.size).toBe(0);
    expect(await build({ engine: 'prose' }).service.rebuild(BUSINESS, NOW)).toBe('unavailable');
  });

  it('stops waiting at its bound', async () => {
    vi.useFakeTimers();
    try {
      const h = build({ engine: 'hang', config: { 'business.ai_digest_timeout_ms': 50 } });
      const pending = h.service.rebuild(BUSINESS, NOW);
      await vi.advanceTimersByTimeAsync(60);
      expect(await pending).toBe('unavailable');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a listing below the review floor that has none, and withdraws one that has', async () => {
    const h = build({ reviewCount: 1 });
    expect(await h.service.rebuild(BUSINESS, NOW)).toBe('kept');

    const withdrawn = build({ reviewCount: 40 });
    await withdrawn.service.rebuild(BUSINESS, NOW);
    const later = build({ reviewCount: 1 });
    later.store.rows = withdrawn.store.rows;
    expect(await later.service.rebuild(BUSINESS, NOW)).toBe('withdrawn');
  });
});

describe('the sweep', () => {
  it('does nothing for a non-positive budget', async () => {
    expect(await build().service.sweep(NOW, 0)).toEqual({ written: 0, withdrawn: 0 });
  });

  it('counts a rebuild that throws as kept rather than failing the pass', async () => {
    const h = build();
    await h.service.rebuild(BUSINESS, NOW);
    h.store.findOne = async () => {
      throw 'odd failure';
    };
    expect(await h.service.sweep(new Date(NOW.getTime() + 400 * 3_600_000), 5)).toEqual({
      written: 0,
      withdrawn: 0,
    });
  });
});
