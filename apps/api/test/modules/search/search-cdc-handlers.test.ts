/**
 * The rest of `SearchCdcConsumer`'s subscriptions (P41 · P43 · P65 · P71 ·
 * P87a): which index each stream reindexes, how an account-scoped event
 * finds its person, and when a campaign change reindexes what it promotes.
 * The write-or-delete core is `indexing.test.ts`'s.
 */

import type { DomainEventEnvelope } from '@jeiger/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { SearchCdcConsumer } from '../../../src/modules/search/cdc/search-cdc.consumer.js';
import { SearchDocumentRegistry } from '../../../src/modules/search/index/document-source.registry.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { SearchIndexService } from '../../../src/modules/search/index/search-index.service.js';
import {
  BUSINESS,
  FakeDocumentSource,
  FakeSearchConfig,
  FakeSearchIndex,
  PRODUCT,
  searchDocument,
} from './support/fakes.js';

const USER = '77777777-2222-4333-8444-555555555555';
const EVENT = '88888888-2222-4333-8444-555555555555';
const CAMPAIGN = '99999999-2222-4333-8444-555555555555';

function envelope(
  name: string,
  subject: { type: string; id: string },
  payload: unknown = null,
): DomainEventEnvelope {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    version: 1,
    occurredAt: '2026-09-10T12:00:00.000Z',
    name,
    actor: { type: 'system' },
    subject,
    payload,
  } as DomainEventEnvelope;
}

describe('SearchCdcConsumer — the other streams', () => {
  let index: FakeSearchIndex;
  let config: FakeSearchConfig;
  let consumer: SearchCdcConsumer;

  beforeEach(() => {
    const registry = new SearchDocumentRegistry();
    registry.register(
      new FakeDocumentSource('product', [searchDocument({ id: PRODUCT, entityType: 'product' })]),
    );
    registry.register(
      new FakeDocumentSource('event', [searchDocument({ id: EVENT, entityType: 'event' })]),
    );
    registry.register(
      new FakeDocumentSource('people', [searchDocument({ id: USER, entityType: 'people' })]),
    );
    index = new FakeSearchIndex();
    config = new FakeSearchConfig();
    config.set('search.index_rules', {
      business: true,
      product: true,
      group: true,
      event: true,
      people: true,
    });
    consumer = new SearchCdcConsumer(
      registry,
      index as unknown as SearchIndexService,
      config as unknown as ConfigStore,
    );
  });

  const upserted = () => index.upserts.map((entry) => `${entry.index}:${entry.document.id}`);

  it('reindexes a product and every event transition', async () => {
    await consumer.onProductUpdated(envelope('product.updated', { type: 'product', id: PRODUCT }));
    await consumer.onEventPublished(envelope('event.published', { type: 'event', id: EVENT }));
    await consumer.onEventUpdated(envelope('event.updated', { type: 'event', id: EVENT }));
    await consumer.onEventCancelled(envelope('event.cancelled', { type: 'event', id: EVENT }));
    expect(upserted()).toEqual([
      `product:${PRODUCT}`,
      `event:${EVENT}`,
      `event:${EVENT}`,
      `event:${EVENT}`,
    ]);
  });

  it('finds the person from the subject or the payload', async () => {
    await consumer.onProfileUpdated(envelope('profile.updated', { type: 'user', id: USER }));
    await consumer.onDatingVisibilityChanged(
      envelope('dating.visibility_changed', { type: 'profile', id: 'p-1' }, { userId: USER }),
    );
    await consumer.onSubscriptionChanged(
      envelope('subscription.changed', { type: 'subscription', id: 's-1' }, { userId: USER }),
    );
    await consumer.onDatingPreferencesUpdated(
      envelope('dating.preferences_updated', { type: 'user', id: USER }),
    );
    expect(upserted()).toEqual([
      `people:${USER}`,
      `people:${USER}`,
      `people:${USER}`,
      `people:${USER}`,
    ]);
  });

  it('does nothing for an event that names no account, or another mode', async () => {
    await consumer.onSubscriptionChanged(
      envelope('subscription.changed', { type: 'subscription', id: 's-1' }, { userId: '' }),
    );
    await consumer.onSubscriptionChanged(
      envelope('subscription.changed', { type: 'subscription', id: 's-1' }, null),
    );
    await consumer.onModeChanged(
      envelope('user.mode_changed', { type: 'user', id: USER }, { mode: 'business' }),
    );
    await consumer.onModeChanged(envelope('user.mode_changed', { type: 'user', id: USER }, null));
    expect(index.upserts).toHaveLength(0);
    await consumer.onModeChanged(
      envelope('user.mode_changed', { type: 'user', id: USER }, { mode: 'dating' }),
    );
    expect(upserted()).toEqual([`people:${USER}`]);
  });

  it('reindexes what a promotion promotes, and never for an auction', async () => {
    const subject = { type: 'ad_campaign', id: CAMPAIGN };
    await consumer.onAdCampaignUpdated(
      envelope('ad_campaign.updated', subject, {
        kind: 'auction',
        subjectType: 'event',
        subjectId: EVENT,
      }),
    );
    await consumer.onAdCampaignUpdated(envelope('ad_campaign.updated', subject, { kind: 'boost' }));
    await consumer.onAdCampaignUpdated(envelope('ad_campaign.updated', subject, null));
    await consumer.onAdCampaignUpdated(
      envelope('ad_campaign.updated', subject, {
        kind: 'boost',
        subjectType: 'offer',
        subjectId: 'x',
      }),
    );
    expect(index.upserts).toHaveLength(0);
    await consumer.onAdCampaignUpdated(
      envelope('ad_campaign.updated', subject, {
        kind: 'event_boost',
        subjectType: 'event',
        subjectId: EVENT,
      }),
    );
    expect(upserted()).toEqual([`event:${EVENT}`]);
  });

  it('skips an index an administrator turned off, and one nothing supplies', async () => {
    config.set('search.index_rules', {
      business: true,
      product: false,
      group: true,
      event: true,
      people: true,
    });
    await consumer.onProductUpdated(envelope('product.updated', { type: 'product', id: PRODUCT }));
    // No business source is registered in this suite.
    await consumer.onBusinessUpdated(
      envelope('business.updated', { type: 'business', id: BUSINESS }),
    );
    expect(index.upserts).toHaveLength(0);
    expect(index.removals).toHaveLength(0);
  });
});

/**
 * PRD §12 q69 (TASK-257): a listing's change rewrites its products too, since
 * a product is searchable only while its listing is `published`. On prod a
 * removed listing restored to `published` had kept its live products out of
 * search, because no product row changed.
 */
describe('SearchCdcConsumer — a listing fans out to its products', () => {
  const LIVE = '11111111-aaaa-4333-8444-555555555555';
  const ARCHIVED = '22222222-aaaa-4333-8444-555555555555';

  function harness(productRule = true) {
    const registry = new SearchDocumentRegistry();
    registry.register(
      new FakeDocumentSource('business', [
        searchDocument({ id: BUSINESS, entityType: 'business' }),
      ]),
    );
    const products = new FakeDocumentSource(
      'product',
      [searchDocument({ id: LIVE, entityType: 'product' })],
      new Set([ARCHIVED]),
    );
    const asked: string[] = [];
    registry.register(
      Object.assign(products, {
        dependents: {
          business: async (businessId: string) => {
            asked.push(businessId);
            return businessId === BUSINESS ? [LIVE, ARCHIVED] : [];
          },
        },
      }),
    );
    const index = new FakeSearchIndex();
    const config = new FakeSearchConfig();
    config.set('search.index_rules', {
      business: true,
      product: productRule,
      group: true,
      event: true,
      people: true,
    });
    const consumer = new SearchCdcConsumer(
      registry,
      index as unknown as SearchIndexService,
      config as unknown as ConfigStore,
    );
    return { consumer, index, products, asked };
  }

  it('writes the listing, then each product it holds, deleting the ones load refuses', async () => {
    const { consumer, index, products, asked } = harness();

    await consumer.onBusinessUpdated(
      envelope('business.updated', { type: 'business', id: BUSINESS }),
    );

    expect(asked).toEqual([BUSINESS]);
    expect(products.loads).toEqual([[LIVE, ARCHIVED]]);
    expect(index.upserts.map((entry) => `${entry.index}:${entry.document.id}`)).toEqual([
      `business:${BUSINESS}`,
      `product:${LIVE}`,
    ]);
    expect(index.removals).toEqual([{ index: 'product', id: ARCHIVED }]);
  });

  it('leaves the products alone while their index is switched off', async () => {
    const { consumer, index, asked } = harness(false);

    await consumer.onBusinessUpdated(
      envelope('business.updated', { type: 'business', id: BUSINESS }),
    );

    expect(asked).toEqual([]);
    expect(index.upserts.map((entry) => entry.index)).toEqual(['business']);
    expect(index.removals).toEqual([]);
  });

  it('does not fan out from a product change or a review of the listing', async () => {
    const { consumer, asked } = harness();

    await consumer.onProductUpdated(envelope('product.updated', { type: 'product', id: LIVE }));
    await consumer.onReviewCreated(
      envelope(
        'review.created',
        { type: 'review', id: LIVE },
        {
          entityType: 'business',
          entityId: BUSINESS,
        },
      ),
    );

    expect(asked).toEqual([]);
  });
});
