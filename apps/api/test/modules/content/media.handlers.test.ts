/**
 * The controller handlers, driven directly.
 *
 * Not an e2e: `admin-routes.e2e.test.ts` already proves every `/admin/media`
 * route carries `@AdminOnly()` and names its permission, and booting Nest to
 * check that a handler forwards its arguments is a slow way to learn very
 * little. What is worth asserting here is the behaviour a route *adds* to the
 * service beneath it, and there are four such things:
 *
 *  - the upload handler refuses a request with no file at all;
 *  - the view counter applies the gallery's visibility rule **before** it
 *    counts, so an item nobody may see is not countable either;
 *  - the report handler writes the row *first* and publishes second, because a
 *    complaint nobody hears is not a stale cache;
 *  - the moderation console writes `admin_audit` for every decision, and writes
 *    it **before** an outright deletion.
 */

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { StorageService } from '../../../src/infra/storage/storage.service.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { AdminMediaController } from '../../../src/modules/content/media/admin-media.controller.js';
import type { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import { GalleryController } from '../../../src/modules/content/media/gallery.controller.js';
import { GalleryService } from '../../../src/modules/content/media/gallery.service.js';
import { MEDIA_AUDIT_ACTIONS } from '../../../src/modules/content/media/media.constants.js';
import { MediaController } from '../../../src/modules/content/media/media.controller.js';
import { MediaEvents } from '../../../src/modules/content/media/media.events.js';
import { MediaService } from '../../../src/modules/content/media/media.service.js';
import type { MediaStore } from '../../../src/modules/content/media/media.store.js';
import type { ModerationPipeline } from '../../../src/modules/content/media/media.types.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { MediaPublicationService } from '../../../src/modules/content/media/publication.service.js';
import type { RequestWithPrincipal } from '../../../src/modules/identity/current-user.decorator.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { FakeConfig } from '../identity/support/fakes.js';
import { FakeEventBus, FakeMediaStore, FakeQueue, FakeStorage } from './support/fakes.js';

const OWNER = '11111111-2222-4333-8444-555555555555';
const STRANGER = '22222222-2222-4333-8444-555555555555';
const MODERATOR = '33333333-2222-4333-8444-555555555555';
const MEDIA = '44444444-2222-4333-8444-555555555555';

const principal = (id: string): Principal => ({ id }) as unknown as Principal;

class AlwaysApprove implements ModerationPipeline {
  readonly name = 'ok';
  async run() {
    return { status: 'approved' as const, signals: [] };
  }
}

function item(overrides: Partial<MediaRow> = {}): MediaRow {
  return {
    id: MEDIA,
    ownerType: 'business',
    ownerId: OWNER,
    kind: 'image',
    status: 'approved',
    variants: {},
    caption: null,
    label: null,
    beforeAfter: null,
    position: 0,
    moderation: null,
    originalKey: `media/business/${OWNER}/${MEDIA}/original.png`,
    originalMime: 'image/png',
    contentHash: 'h',
    byteSize: 1,
    width: 1,
    height: 1,
    durationSeconds: null,
    viewCount: 0,
    published: false,
    uploadedBy: OWNER,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as MediaRow;
}

function harness(): {
  media: MediaController;
  galleries: GalleryController;
  admin: AdminMediaController;
  store: FakeMediaStore;
  bus: FakeEventBus;
  storage: FakeStorage;
  audited: { action: string; entityId: string }[];
} {
  const store = new FakeMediaStore();
  const storage = new FakeStorage();
  const bus = new FakeEventBus();
  const config = new FakeConfig();
  const audited: { action: string; entityId: string }[] = [];

  const owners = new MediaOwnerRegistry();
  owners.register({
    ownerType: 'business',
    canManage: async (viewer, ownerId) => viewer.id === ownerId,
    isVisible: async () => true,
  });

  const publication = new MediaPublicationService(
    storage as unknown as StorageService,
    config as unknown as ConfigStore,
  );
  const events = new MediaEvents(bus as unknown as EventBusPublisher);
  const service = new MediaService(
    store as unknown as MediaStore,
    owners,
    storage as unknown as StorageService,
    publication,
    config as unknown as ConfigStore,
    new FakeQueue() as unknown as QueueService,
    events,
    new AlwaysApprove(),
  );
  const gallery = new GalleryService(
    store as unknown as MediaStore,
    owners,
    publication,
    config as unknown as ConfigStore,
  );
  const audit = {
    record: async (record: { action: string; entityId: string }) => {
      audited.push({ action: record.action, entityId: record.entityId });
    },
  } as unknown as AuditService;

  return {
    media: new MediaController(service, gallery, store as unknown as MediaStore, events),
    galleries: new GalleryController(gallery, service),
    admin: new AdminMediaController(service, gallery, store as unknown as MediaStore, audit),
    store,
    bus,
    storage,
    audited,
  };
}

describe('POST /media', () => {
  it('refuses a multipart body with no file in it', async () => {
    const h = harness();

    await expect(
      h.media.upload(principal(OWNER), { ownerType: 'business', ownerId: OWNER }, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

/**
 * The handler takes the **request**, not a principal.
 *
 * It used to take `@CurrentUser() principal: Principal | undefined`, and this
 * suite passed `undefined` straight to the method — which is why it asserted
 * "serves an approved item to a logged-out visitor" while the route answered
 * `401` to every one of them. A unit test that calls a controller method never
 * runs its param decorators, and `@CurrentUser()` throws when `request.user` is
 * absent.
 *
 * Found by `apps/web`'s P29 search page. The shape below is what the decorator
 * would have produced, so the same blind spot cannot reopen: an anonymous read
 * is now a request with no `user`, which is what actually arrives.
 */
const anonymous = {} as RequestWithPrincipal;

describe('GET /media/:id', () => {
  it('serves an approved item to a logged-out visitor', async () => {
    const h = harness();
    h.store.rows.push(item());

    await expect(h.media.item(anonymous, { id: MEDIA })).resolves.toMatchObject({ id: MEDIA });
  });

  it('is a 404 for an item that does not exist', async () => {
    const h = harness();

    await expect(h.media.item(anonymous, { id: MEDIA })).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('POST /media/:id/view', () => {
  it('counts a view for someone who may see the item', async () => {
    const h = harness();
    const row = item();
    h.store.rows.push(row);

    await h.media.recordView(principal(STRANGER), { id: MEDIA });

    expect(row.viewCount).toBe(1);
  });

  it('does not count a view of something the viewer may not see', async () => {
    const h = harness();
    const row = item({ status: 'pending' });
    h.store.rows.push(row);

    // The visibility check runs first: an item nobody may see must not be
    // countable either, or a ranking is trivially inflatable.
    await expect(h.media.recordView(principal(STRANGER), { id: MEDIA })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(row.viewCount).toBe(0);
  });
});

describe('PATCH /media/:id', () => {
  it('refuses an empty body rather than answering 200 having written nothing', async () => {
    const h = harness();
    h.store.rows.push(item());

    await expect(h.media.update(principal(OWNER), { id: MEDIA }, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('applies a caption change and announces it', async () => {
    const h = harness();
    const row = item();
    h.store.rows.push(row);

    await h.media.update(principal(OWNER), { id: MEDIA }, { caption: 'The terrace' });

    expect(row.caption).toBe('The terrace');
    expect(h.bus.published.at(-1)?.payload).toMatchObject({ action: 'updated' });
  });
});

describe('POST /media/:id/report', () => {
  it('writes the row before it publishes the event', async () => {
    const h = harness();
    h.store.rows.push(item());
    const order: string[] = [];
    const recordReport = h.store.recordReport.bind(h.store);
    h.store.recordReport = async (input) => {
      order.push('row');
      return recordReport(input);
    };
    vi.spyOn(h.bus, 'publish').mockImplementation(async () => {
      order.push('event');
      return { envelope: {}, streamId: '0-0' };
    });

    await h.media.report(principal(STRANGER), { id: MEDIA }, { reason: 'weapon' });

    // The bus is at-least-once and P25 does not exist yet: a complaint that
    // lived only in a stream nobody consumed would be a complaint nobody heard.
    expect(order).toEqual(['row', 'event']);
  });

  it('treats a second report from the same person as the same report', async () => {
    const h = harness();
    h.store.rows.push(item());

    await h.media.report(principal(STRANGER), { id: MEDIA }, { reason: 'weapon' });
    await h.media.report(principal(STRANGER), { id: MEDIA }, { reason: 'nudity' });

    expect(h.store.reports).toHaveLength(1);
    expect(h.store.reports[0]?.reason).toBe('nudity');
  });

  it('is a 404 for an item that is not there', async () => {
    const h = harness();

    await expect(
      h.media.report(principal(STRANGER), { id: MEDIA }, { reason: 'spam' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('the gallery routes', () => {
  it('defaults to the owner’s arrangement', async () => {
    const h = harness();
    h.store.rows.push(item());

    await expect(
      h.galleries.list({ user: principal(OWNER) }, { ownerType: 'business', ownerId: OWNER }, {}),
    ).resolves.toHaveLength(1);
  });

  it('reads a public gallery with no principal at all', async () => {
    /*
     * P17 wrote this route as `@Public()` *and* `@CurrentUser()`, which cannot
     * both hold: the decorator throws a 401 when `request.user` is absent,
     * which is the ordinary case for a logged-out visitor — so every anonymous
     * read of a business's photos was a 401. P22 found it against the running
     * stack and moved the read to `@Req()`.
     *
     * The regression is only visible from a request with no user on it, which
     * is why this test passes the empty request rather than a principal.
     */
    const h = harness();
    h.store.rows.push(item());

    await expect(
      h.galleries.list({}, { ownerType: 'business', ownerId: OWNER }, {}),
    ).resolves.toHaveLength(1);
  });

  it('maps a reorder that does not match the gallery to a 400', async () => {
    const h = harness();
    h.store.rows.push(item(), item({ id: STRANGER }));

    await expect(
      h.galleries.reorder(
        principal(OWNER),
        { ownerType: 'business', ownerId: OWNER },
        { mediaIds: [MEDIA] },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('the moderation console', () => {
  it('lists what is waiting', async () => {
    const h = harness();
    h.store.rows.push(item({ status: 'pending' }));

    const page = await h.admin.queue({});

    expect(page.total).toBe(1);
    expect(page.items).toHaveLength(1);
  });

  it('shows one item whatever its state, with the pipeline’s reasoning', async () => {
    const h = harness();
    h.store.rows.push(item({ status: 'rejected' }));

    await expect(h.admin.item({ id: MEDIA })).resolves.toMatchObject({ status: 'rejected' });
  });

  it('audits an approval', async () => {
    const h = harness();
    h.store.rows.push(item({ status: 'pending' }));

    await h.admin.decide(principal(MODERATOR), { id: MEDIA }, { status: 'approved' });

    expect(h.audited).toEqual([{ action: MEDIA_AUDIT_ACTIONS.approve, entityId: MEDIA }]);
  });

  it('refuses a rejection with no note, before anything is written', async () => {
    const h = harness();
    const row = item({ status: 'pending' });
    h.store.rows.push(row);

    await expect(
      h.admin.decide(principal(MODERATOR), { id: MEDIA }, { status: 'rejected' }),
    ).rejects.toThrow();
    expect(row.status).toBe('pending');
    expect(h.audited).toEqual([]);
  });

  it('audits an outright deletion before it happens', async () => {
    const h = harness();
    h.store.rows.push(item());
    const order: string[] = [];
    const remove = h.store.deleteRow.bind(h.store);
    h.store.deleteRow = async (id) => {
      order.push('delete');
      return remove(id);
    };
    const audit = h.audited;
    const push = audit.push.bind(audit);
    audit.push = (...args) => {
      order.push('audit');
      return push(...args);
    };

    await h.admin.remove(principal(MODERATOR), { id: MEDIA });

    // The receipt survives a failure halfway through — the ordering
    // `ErasureService` uses, for the same reason.
    expect(order).toEqual(['audit', 'delete']);
    expect(h.store.rows).toHaveLength(0);
  });

  it('is a 404 for an item that is not there', async () => {
    const h = harness();

    await expect(h.admin.remove(principal(MODERATOR), { id: MEDIA })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
