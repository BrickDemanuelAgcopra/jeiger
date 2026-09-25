/**
 * The CMS seam (feature map §6 "CMS hero & sections", §36).
 *
 * Nothing registers into this until P90, which is exactly why it is worth
 * testing now: the two behaviours that matter are what happens when *nobody*
 * has registered, and what happens when a provider fails. Both are the same
 * answer — an empty array — and both would otherwise be discovered the day
 * marketing's first banner takes the home page down.
 */

import { describe, expect, it, vi } from 'vitest';

import { FeedSectionRegistry } from '../../../src/modules/feed/feed-section.registry.js';

const CONTEXT = { region: 'US', locationId: null };

function section(key: string, afterPosition: number) {
  return {
    key,
    kind: 'banner' as const,
    title: key,
    subtitle: null,
    imageUrl: null,
    href: null,
    afterPosition,
    items: [],
  };
}

describe('FeedSectionRegistry', () => {
  it('answers with nothing at all when no module has registered', async () => {
    // The shipped state until P90. An always-present empty array is what lets
    // P29's home page be written once rather than rebuilt when the CMS arrives.
    const registry = new FeedSectionRegistry();

    expect(registry.registered()).toEqual([]);
    expect(await registry.sectionsFor(CONTEXT)).toEqual([]);
  });

  it('collects from every provider, in the order a client will insert them', async () => {
    const registry = new FeedSectionRegistry();
    registry.register({
      name: 'cms',
      sectionsFor: async () => [section('hero', 0), section('c', 12)],
    });
    registry.register({ name: 'editorial', sectionsFor: async () => [section('b', 6)] });

    expect((await registry.sectionsFor(CONTEXT)).map((band) => band.key)).toEqual([
      'hero',
      'b',
      'c',
    ]);
  });

  it('sorts rather than trusting each provider’s own order', async () => {
    // With two registered, neither can know where the other's bands land.
    const registry = new FeedSectionRegistry();
    registry.register({
      name: 'cms',
      sectionsFor: async () => [section('late', 30), section('early', 3)],
    });

    expect((await registry.sectionsFor(CONTEXT)).map((band) => band.key)).toEqual([
      'early',
      'late',
    ]);
  });

  it('contributes nothing rather than failing the home page when a provider throws', async () => {
    // A home page with no banner beats a home page that 500s because a banner
    // could not be fetched. The grid is the product; the bands are not.
    const registry = new FeedSectionRegistry();
    registry.register({
      name: 'broken',
      sectionsFor: async () => {
        throw new Error('the CMS is down');
      },
    });
    registry.register({ name: 'working', sectionsFor: async () => [section('hero', 0)] });

    expect((await registry.sectionsFor(CONTEXT)).map((band) => band.key)).toEqual(['hero']);
  });

  it('replaces rather than duplicating when a module registers twice', async () => {
    // A hot reload, or a test that builds the graph again — the arrangement
    // `DataRightsRegistry` uses.
    const registry = new FeedSectionRegistry();
    const warn = vi.spyOn(registry['logger'], 'warn').mockImplementation(() => undefined);

    registry.register({ name: 'cms', sectionsFor: async () => [section('old', 0)] });
    registry.register({ name: 'cms', sectionsFor: async () => [section('new', 0)] });

    expect(registry.registered()).toEqual(['cms']);
    expect((await registry.sectionsFor(CONTEXT)).map((band) => band.key)).toEqual(['new']);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('tells a provider the place and nothing about the viewer', async () => {
    /*
     * Editorial bands are a place-and-language decision (feature map §36 lists
     * "city guides" and "localization"). A provider that could see the account
     * would be a recommendation engine, which is `recommendation.weights` and
     * P83 — and would make every reader's home page uncacheable.
     */
    const registry = new FeedSectionRegistry();
    const sectionsFor = vi.fn().mockResolvedValue([]);
    registry.register({ name: 'cms', sectionsFor });

    await registry.sectionsFor(CONTEXT);

    expect(Object.keys(sectionsFor.mock.calls[0]?.[0] ?? {}).toSorted()).toEqual([
      'locationId',
      'region',
    ]);
  });
});
