/**
 * The moderation seam: the rules-only pass, the console's decisions, and what
 * happens when the pipeline itself is unavailable.
 *
 * The property worth stating: **a pipeline failure is `pending`, never
 * `approved` and never `rejected`.** Fail-open would put unmoderated content on
 * a CDN the moment a detector goes down; fail-closed-as-rejection would accuse
 * people because of an outage. `pending` is the only answer that is wrong in
 * neither direction.
 */

import { describe, expect, it } from 'vitest';

import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { StorageService } from '../../../src/infra/storage/storage.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import { MediaEvents } from '../../../src/modules/content/media/media.events.js';
import { MediaService } from '../../../src/modules/content/media/media.service.js';
import type { MediaStore } from '../../../src/modules/content/media/media.store.js';
import type {
  ModerationPipeline,
  ModerationSubject,
} from '../../../src/modules/content/media/media.types.js';
import {
  RULE_SIGNALS,
  RulesOnlyModerationPass,
} from '../../../src/modules/content/media/moderation/rules-only.pass.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { MediaPublicationService } from '../../../src/modules/content/media/publication.service.js';
import { FakeConfig } from '../identity/support/fakes.js';
import { FakeEventBus, FakeMediaStore, FakeQueue, FakeStorage } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const MODERATOR = '55555555-2222-4333-8444-555555555555';
const MEDIA_ID = '66666666-2222-4333-8444-555555555555';

const subject = (overrides: Partial<ModerationSubject> = {}): ModerationSubject => ({
  mediaId: MEDIA_ID,
  ownerType: 'business',
  ownerId: USER,
  kind: 'image',
  contentHash: 'c'.repeat(64),
  byteSize: 1_000,
  width: 800,
  height: 600,
  durationSeconds: null,
  mime: 'image/png',
  readOriginal: async () => Buffer.alloc(0),
  readVariant: async () => null,
  perceptualHash: null,
  ...overrides,
});

describe('the rules-only pass', () => {
  it('approves what it has no rule against', async () => {
    const config = new FakeConfig();
    const pass = new RulesOnlyModerationPass(config as unknown as ConfigStore, {
      hasRejected: async () => false,
    });

    // With no detectors, a queue every upload enters is a product that does not
    // work rather than one that is safe. P85 changes this; the switch below is
    // what a deployment throws in the meantime.
    await expect(pass.run(subject())).resolves.toEqual({ status: 'approved', signals: [] });
  });

  it('refuses a re-upload of bytes that were rejected before', async () => {
    const config = new FakeConfig();
    const pass = new RulesOnlyModerationPass(config as unknown as ConfigStore, {
      hasRejected: async (hash) => hash === 'c'.repeat(64),
    });

    const outcome = await pass.run(subject());

    expect(outcome.status).toBe('rejected');
    expect(outcome.signals[0]?.key).toBe(RULE_SIGNALS.previouslyRejected);
  });

  it('holds everything when moderation.media_review_required is on', async () => {
    const config = new FakeConfig().set('moderation.media_review_required', true);
    const pass = new RulesOnlyModerationPass(config as unknown as ConfigStore, {
      hasRejected: async () => false,
    });

    const outcome = await pass.run(subject());

    expect(outcome.status).toBe('pending');
    expect(outcome.signals[0]?.key).toBe(RULE_SIGNALS.reviewRequired);
  });

  it('rejects a known-bad hash even when review is required', async () => {
    // The hash rule runs first: an item that is already banned should not sit
    // in a human queue for somebody to ban again.
    const config = new FakeConfig().set('moderation.media_review_required', true);
    const pass = new RulesOnlyModerationPass(config as unknown as ConfigStore, {
      hasRejected: async () => true,
    });

    expect((await pass.run(subject())).status).toBe('rejected');
  });

  it('names itself, so moderation_json says which implementation decided', () => {
    const pass = new RulesOnlyModerationPass(new FakeConfig() as unknown as ConfigStore, {
      hasRejected: async () => false,
    });
    expect(pass.name).toBe('rules-only');
  });
});

/* ------------------------------------------------------------------ service */

function row(overrides: Partial<MediaRow> = {}): MediaRow {
  return {
    id: MEDIA_ID,
    ownerType: 'business',
    ownerId: USER,
    kind: 'image',
    status: 'pending',
    sensitive: false,
    perceptualHash: null,
    variants: {
      thumb: {
        name: 'thumb',
        key: `media/business/${USER}/${MEDIA_ID}/thumb.webp`,
        contentType: 'image/webp',
        bytes: 100,
        width: 320,
        height: 240,
      },
    },
    caption: null,
    label: null,
    beforeAfter: null,
    position: 0,
    moderation: null,
    originalKey: `media/business/${USER}/${MEDIA_ID}/original.png`,
    originalMime: 'image/png',
    contentHash: 'c'.repeat(64),
    byteSize: 1_000,
    width: 800,
    height: 600,
    durationSeconds: null,
    viewCount: 0,
    published: false,
    uploadedBy: USER,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as MediaRow;
}

function harness(pipeline: ModerationPipeline): {
  service: MediaService;
  store: FakeMediaStore;
  storage: FakeStorage;
  bus: FakeEventBus;
} {
  const store = new FakeMediaStore();
  const storage = new FakeStorage();
  const bus = new FakeEventBus();
  const config = new FakeConfig();

  const service = new MediaService(
    store as unknown as MediaStore,
    new MediaOwnerRegistry(),
    storage as unknown as StorageService,
    new MediaPublicationService(
      storage as unknown as StorageService,
      config as unknown as ConfigStore,
    ),
    config as unknown as ConfigStore,
    new FakeQueue() as unknown as QueueService,
    new MediaEvents(bus as unknown as EventBusPublisher),
    pipeline,
  );

  return { service, store, storage, bus };
}

class Broken implements ModerationPipeline {
  readonly name = 'broken';
  async run(): Promise<never> {
    throw new Error('the detector service is down');
  }
}

class AlwaysApprove implements ModerationPipeline {
  readonly name = 'ok';
  async run() {
    return { status: 'approved' as const, signals: [] };
  }
}

describe('when the pipeline is unavailable', () => {
  it('holds the item pending rather than approving or rejecting it', async () => {
    const h = harness(new Broken());

    const verdict = await h.service.moderate(subject());

    // Approving would put unmoderated content on a CDN because a detector was
    // down; rejecting would accuse someone because of an outage.
    expect(verdict.status).toBe('pending');
    expect(verdict.signals[0]?.key).toBe('pipeline.unavailable');
  });
});

describe('a moderator’s decision', () => {
  it('publishes an approved item whose owner type is public', async () => {
    const h = harness(new AlwaysApprove());
    const item = row();
    h.store.rows.push(item);
    await h.storage.putObject('private', item.variants.thumb!.key, Buffer.from('b'), 'image/webp');

    const updated = await h.service.decide(item.id, 'approved', MODERATOR, undefined);

    expect(updated.status).toBe('approved');
    expect(updated.published).toBe(true);
    expect(h.storage.keysIn('public')).toEqual([item.variants.thumb!.key]);
    expect(h.bus.published.at(-1)?.name).toBe('media.updated');
  });

  /*
   * P85a · `MED-1`. The blur has to be a property of the platform rather than a
   * request to the browser: a CDN URL is stable, unsigned and shareable, so an
   * item the Private Detector blurred must not be on the CDN at all.
   */
  it('does not publish an approved item the detectors marked sensitive', async () => {
    const h = harness(new AlwaysApprove());
    const item = row({ sensitive: true });
    h.store.rows.push(item);
    await h.storage.putObject('private', item.variants.thumb!.key, Buffer.from('b'), 'image/webp');

    const updated = await h.service.decide(item.id, 'approved', MODERATOR, undefined);

    expect(updated.status).toBe('approved');
    expect(updated.sensitive).toBe(true);
    expect(updated.published).toBe(false);
    expect(h.storage.keysIn('public')).toEqual([]);
  });

  it('takes a published item off the CDN when a moderator marks it sensitive', async () => {
    const h = harness(new AlwaysApprove());
    const item = row({ status: 'approved', published: true });
    h.store.rows.push(item);
    await h.storage.putObject('private', item.variants.thumb!.key, Buffer.from('b'), 'image/webp');
    await h.storage.putObject('public', item.variants.thumb!.key, Buffer.from('b'), 'image/webp');

    const updated = await h.service.decide(item.id, 'approved', MODERATOR, undefined, true);

    expect(updated.sensitive).toBe(true);
    expect(updated.published).toBe(false);
    expect(h.storage.keysIn('public')).toEqual([]);
  });

  it('keeps the detectors’ blur when a moderator approves without saying otherwise', async () => {
    // Approving an item and deciding everybody may see it unasked are separate
    // judgements, so an approval must not quietly clear a blur.
    const h = harness(new AlwaysApprove());
    const item = row({ sensitive: true });
    h.store.rows.push(item);
    await h.storage.putObject('private', item.variants.thumb!.key, Buffer.from('b'), 'image/webp');

    expect((await h.service.decide(item.id, 'approved', MODERATOR, undefined)).sensitive).toBe(
      true,
    );
  });

  it('publishes once a moderator clears the blur', async () => {
    const h = harness(new AlwaysApprove());
    const item = row({ sensitive: true });
    h.store.rows.push(item);
    await h.storage.putObject('private', item.variants.thumb!.key, Buffer.from('b'), 'image/webp');

    const updated = await h.service.decide(item.id, 'approved', MODERATOR, undefined, false);

    expect(updated.sensitive).toBe(false);
    expect(updated.published).toBe(true);
    expect(h.storage.keysIn('public')).toEqual([item.variants.thumb!.key]);
  });

  it('takes a rejected item off the CDN again', async () => {
    const h = harness(new AlwaysApprove());
    const item = row({ status: 'approved', published: true });
    h.store.rows.push(item);
    await h.storage.putObject('private', item.variants.thumb!.key, Buffer.from('b'), 'image/webp');
    await h.storage.putObject('public', item.variants.thumb!.key, Buffer.from('b'), 'image/webp');

    const updated = await h.service.decide(item.id, 'rejected', MODERATOR, 'Nudity.');

    expect(updated.status).toBe('rejected');
    expect(updated.published).toBe(false);
    expect(h.storage.keysIn('public')).toEqual([]);
    // The private copy stays: it is what an appeal argues about.
    expect(h.storage.keysIn('private')).toEqual([item.variants.thumb!.key]);
  });

  /*
   * TASK-117f: publishing moves the variants, so an item is stored once in
   * whichever bucket `published` names, through every decision.
   */
  it('moves an item between the buckets and keeps one copy at every step', async () => {
    const h = harness(new AlwaysApprove());
    const item = row();
    const key = item.variants.thumb!.key;
    h.store.rows.push(item);
    await h.storage.putObject('private', key, Buffer.from('b'), 'image/webp');

    const where = () => ({
      private: h.storage.keysIn('private'),
      public: h.storage.keysIn('public'),
    });

    await h.service.decide(item.id, 'approved', MODERATOR, undefined);
    expect(where()).toEqual({ private: [], public: [key] });

    await h.service.decide(item.id, 'rejected', MODERATOR, 'Nudity.');
    expect(where()).toEqual({ private: [key], public: [] });

    await h.service.decide(item.id, 'approved', MODERATOR, 'On appeal.');
    expect(where()).toEqual({ private: [], public: [key] });

    // Approving what is already published copies nothing, so it cannot fail on
    // the private copy that is no longer there.
    await h.service.decide(item.id, 'approved', MODERATOR, 'Again.');
    expect(where()).toEqual({ private: [], public: [key] });
    expect(h.storage.objects.get(`public:${key}`)?.body.toString()).toBe('b');
  });

  it('records who decided and why, so a rejection can be appealed', async () => {
    const h = harness(new AlwaysApprove());
    const item = row();
    h.store.rows.push(item);

    await h.service.decide(item.id, 'rejected', MODERATOR, 'Contains a phone number.');

    expect(item.moderation).toMatchObject({
      status: 'rejected',
      pipeline: 'console',
      decidedBy: MODERATOR,
      note: 'Contains a phone number.',
    });
  });

  it('never publishes a profile item, however it was decided', async () => {
    const h = harness(new AlwaysApprove());
    const item = row({ ownerType: 'profile', ownerId: USER });
    h.store.rows.push(item);
    await h.storage.putObject('private', item.variants.thumb!.key, Buffer.from('b'), 'image/webp');

    const updated = await h.service.decide(item.id, 'approved', MODERATOR, undefined);

    expect(updated.status).toBe('approved');
    expect(updated.published).toBe(false);
    expect(h.storage.keysIn('public')).toEqual([]);
  });
});
