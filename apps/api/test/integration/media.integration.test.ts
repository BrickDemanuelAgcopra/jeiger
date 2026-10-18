/**
 * The media tables against a real PostgreSQL (`MED-1`, P17).
 *
 * Five of the migration's properties are things only a database can prove,
 * because a constraint either refuses or it does not:
 *
 * 1. **A gallery has one item per position.** `UNIQUE (owner_type, owner_id,
 *    position)` — and the two-pass reorder is what lets two items swap under
 *    it. A fake store cannot fail this, which is exactly why the reorder's
 *    negative first pass is easy to "simplify" away.
 * 2. **Only an approved item may be published.**
 *    `CHECK (NOT published OR status = 'approved')` — the whole public/private
 *    story as a table constraint rather than as a code path.
 * 3. **The three vocabularies are closed**, written from the contracts
 *    constants, so a row that reached the table another way still cannot claim
 *    a status the pipeline has no branch for.
 * 4. **A report cascades with its media.** A report of a deleted photo is a
 *    queue item nobody can act on.
 * 5. **One person reports one item once**, and a second report updates the
 *    first rather than violating the index.
 *
 * The schema is built once and the rows are truncated between tests, the
 * arrangement `taxonomy.integration.test.ts` explains.
 */

import { DataSource, type Repository } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { MediaAudioKind1789005500000 } from '../../src/migrations/1789005500000-MediaAudioKind.js';
import { MediaDetectors1789006700000 } from '../../src/migrations/1789006700000-MediaDetectors.js';
import { MediaReportRow } from '../../src/modules/content/media/entities/media-report.entity.js';
import { MediaRow } from '../../src/modules/content/media/entities/media.entity.js';
import { MediaStore, type NewMedia } from '../../src/modules/content/media/media.store.js';
import type { EventBusPublisher } from '../../src/infra/event-bus/event-bus.publisher.js';
import type { QueueService } from '../../src/infra/queue/queue.service.js';
import type { StorageService } from '../../src/infra/storage/storage.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { MediaEvents } from '../../src/modules/content/media/media.events.js';
import { MediaService } from '../../src/modules/content/media/media.service.js';
import { MediaOwnerRegistry } from '../../src/modules/content/media/owners/media-owner.registry.js';
import { MediaPublicationService } from '../../src/modules/content/media/publication.service.js';
import { FakeConfig } from '../modules/identity/support/fakes.js';
import { FakeEventBus, FakeQueue, FakeStorage } from '../modules/content/support/fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const OWNER = 'dddddddd-0000-4000-8000-00000000000a';
const OTHER_OWNER = 'dddddddd-0000-4000-8000-00000000000b';
const UPLOADER = 'dddddddd-0000-4000-8000-00000000000c';
const REPORTER = 'dddddddd-0000-4000-8000-00000000000d';

let seq = 0;
function newMedia(overrides: Partial<NewMedia> = {}): NewMedia {
  seq += 1;
  const id = `eeeeeeee-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  return {
    id,
    ownerType: 'business',
    ownerId: OWNER,
    kind: 'image',
    status: 'approved',
    sensitive: false,
    perceptualHash: null,
    variants: {
      thumb: {
        name: 'thumb',
        key: `media/business/${OWNER}/${id}/thumb.webp`,
        contentType: 'image/webp',
        bytes: 1_024,
        width: 320,
        height: 240,
      },
    },
    caption: null,
    label: null,
    beforeAfter: null,
    moderation: null,
    originalKey: `media/business/${OWNER}/${id}/original.png`,
    originalMime: 'image/png',
    contentHash: `${id}-hash`,
    byteSize: 51_200,
    width: 2_048,
    height: 1_536,
    durationSeconds: null,
    published: false,
    uploadedBy: UPLOADER,
    ...overrides,
  };
}

describe('the media tables', () => {
  let dataSource: DataSource;
  let store: MediaStore;
  let media: Repository<MediaRow>;
  let reports: Repository<MediaReportRow>;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateMediaTables1789001000000().up(runner);
      // P85a. Hand-listed like the rest, and P57's warning applies: a suite
      // that builds its schema from a subset of the migrations drifts the
      // first time another one touches a table it borrows.
      await new MediaDetectors1789006700000().up(runner);
    } finally {
      await runner.release();
    }
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE media CASCADE');
    media = dataSource.getRepository(MediaRow);
    reports = dataSource.getRepository(MediaReportRow);
    store = new MediaStore(media, reports, dataSource);
  });

  describe('the migration', () => {
    it('applies and reverts cleanly', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new CreateMediaTables1789001000000().down(runner);
        await expect(dataSource.query("SELECT to_regclass('public.media')")).resolves.toEqual([
          { to_regclass: null },
        ]);
        await new CreateMediaTables1789001000000().up(runner);
        // Dropping the table took P85a's columns with it, so they come back
        // here too — otherwise every test after this one runs against a
        // `media` two columns short of the entity.
        await new MediaDetectors1789006700000().up(runner);
      } finally {
        await runner.release();
      }

      await expect(dataSource.query("SELECT to_regclass('public.media')")).resolves.toEqual([
        { to_regclass: 'media' },
      ]);
    });

    it('closes the three vocabularies', async () => {
      const insert = (column: string, value: string) =>
        dataSource.query(
          `INSERT INTO media (owner_type, owner_id, kind, status, original_key, original_mime,
             content_hash, byte_size, uploaded_by)
           VALUES ($1, $2, $3, $4, 'k', 'image/png', 'h', 1, $5)`,
          [
            column === 'owner_type' ? value : 'business',
            OWNER,
            column === 'kind' ? value : 'image',
            column === 'status' ? value : 'approved',
            UPLOADER,
          ],
        );

      await expect(insert('owner_type', 'invoice')).rejects.toThrow(/owner_type_check/u);
      await expect(insert('kind', 'hologram')).rejects.toThrow(/kind_check/u);
      await expect(insert('status', 'quarantined')).rejects.toThrow(/status_check/u);
    });

    /*
     * P71 · `SOC-2`. `CreateMediaTables` writes its CHECK from the live
     * `MEDIA_KINDS`, so a fresh schema already admits `audio`; an existing one
     * gets it from `MediaAudioKind`, whose `down` is the two-kind CHECK.
     */
    it('admits a voice note after MediaAudioKind, and refuses it again on the way down', async () => {
      const insertAudio = () =>
        dataSource.query(
          `INSERT INTO media (owner_type, owner_id, kind, status, original_key, original_mime,
             content_hash, byte_size, uploaded_by)
           VALUES ('conversation', $1, 'audio', 'pending', 'k', 'video/webm', 'h', 1, $2)`,
          [OWNER, UPLOADER],
        );
      const runner = dataSource.createQueryRunner();
      try {
        await new MediaAudioKind1789005500000().down(runner);
        await expect(insertAudio()).rejects.toThrow(/kind_check/u);
        await new MediaAudioKind1789005500000().up(runner);
        await expect(insertAudio()).resolves.toBeDefined();
      } finally {
        await runner.release();
      }
    });

    /*
     * P85a · `MED-1`. The stolen-photo signal, which is the one detector with
     * no model behind it — so it is also the only one this suite can prove end
     * to end, against the real index and the real predicate.
     */
    describe('the perceptual hash (P85a)', () => {
      const HASH = 'abcdef0123456789';

      it('sees the same picture under a different owner', async () => {
        await store.insertAtEnd(newMedia({ perceptualHash: HASH }));
        await expect(store.hasForeignMatch(HASH, 'business', OTHER_OWNER)).resolves.toBe(true);
      });

      it('does not see an owner’s own picture', async () => {
        // Re-posting your own work is not the thing being detected, and this
        // is the condition the whole signal turns on.
        await store.insertAtEnd(newMedia({ perceptualHash: HASH }));
        await expect(store.hasForeignMatch(HASH, 'business', OWNER)).resolves.toBe(false);
      });

      it('does not see a rejected item', async () => {
        // Content moderation has removed must not become an accusation
        // against the next person who uploads something like it.
        await store.insertAtEnd(
          newMedia({ perceptualHash: HASH, status: 'rejected', published: false }),
        );
        await expect(store.hasForeignMatch(HASH, 'business', OTHER_OWNER)).resolves.toBe(false);
      });

      it('sees nothing when no row carries the hash', async () => {
        await store.insertAtEnd(newMedia({ perceptualHash: null }));
        await expect(store.hasForeignMatch(HASH, 'business', OTHER_OWNER)).resolves.toBe(false);
      });

      it('refuses a hash that is not the documented shape', async () => {
        // Constructing the state the constraint refuses, rather than trusting
        // that no seeded row happens to be in it (P57's rule).
        await expect(
          media.save(media.create({ ...newMedia({ perceptualHash: 'NOTAHASH' }) })),
        ).rejects.toThrow(/perceptual_hash_shape_check/u);
      });

      it('defaults sensitive to false and stores it independently of status', async () => {
        const row = await store.insertAtEnd(newMedia({ sensitive: true, status: 'pending' }));
        const stored = await media.findOneByOrFail({ id: row.id });
        expect(stored.sensitive).toBe(true);
        // No CHECK ties the two together: all four combinations are meaningful.
        const plain = await store.insertAtEnd(newMedia({ status: 'approved' }));
        expect((await media.findOneByOrFail({ id: plain.id })).sensitive).toBe(false);
      });
    });

    it('refuses to publish anything but an approved item', async () => {
      // The whole public/private story, as a constraint rather than as a code
      // path every future caller has to remember.
      await expect(
        media.save(media.create({ ...newMedia({ status: 'pending', published: true }) })),
      ).rejects.toThrow(/media_published_check/u);
    });

    it('refuses a zero-byte upload', async () => {
      await expect(media.save(media.create({ ...newMedia({ byteSize: 0 }) }))).rejects.toThrow(
        /byte_size_check/u,
      );
    });
  });

  describe('positions', () => {
    it('gives each new item the next position in its own gallery', async () => {
      const first = await store.insertAtEnd(newMedia());
      const second = await store.insertAtEnd(newMedia());
      // A different owner starts again at zero.
      const elsewhere = await store.insertAtEnd(newMedia({ ownerId: OTHER_OWNER }));

      expect([first.position, second.position, elsewhere.position]).toEqual([0, 1, 0]);
    });

    it('refuses two items at one position', async () => {
      await store.insertAtEnd(newMedia());

      await expect(media.save(media.create({ ...newMedia(), position: 0 }))).rejects.toThrow(
        /media_owner_position_key/u,
      );
    });

    it('lets two items swap, which is what the two-pass reorder is for', async () => {
      const first = await store.insertAtEnd(newMedia());
      const second = await store.insertAtEnd(newMedia());

      // Writing the new indices directly would collide on the unique index the
      // moment the first UPDATE lands.
      await store.reorder('business', OWNER, [second.id, first.id]);

      const rows = await store.gallery({ ownerType: 'business', ownerId: OWNER, limit: 10 });
      expect(rows.map((row) => row.id)).toEqual([second.id, first.id]);
      expect(rows.map((row) => row.position)).toEqual([0, 1]);
    });

    it('reverses a whole gallery, which is the worst case for the constraint', async () => {
      const items = [];
      for (let index = 0; index < 5; index += 1) {
        // eslint-disable-next-line no-await-in-loop -- positions must be sequential.
        items.push(await store.insertAtEnd(newMedia()));
      }

      await store.reorder('business', OWNER, items.map((row) => row.id).toReversed());

      const rows = await store.gallery({ ownerType: 'business', ownerId: OWNER, limit: 10 });
      expect(rows.map((row) => row.id)).toEqual(items.map((row) => row.id).toReversed());
    });
  });

  describe('the bigint columns', () => {
    it('come back as numbers, so a size comparison is arithmetic', async () => {
      const row = await store.insertAtEnd(newMedia({ byteSize: 9 }));
      const read = await store.require(row.id);

      expect(typeof read.byteSize).toBe('number');
      expect(read.byteSize > 10).toBe(false);
      expect(typeof read.viewCount).toBe('number');
    });

    it('increments a view count atomically', async () => {
      const row = await store.insertAtEnd(newMedia());

      await Promise.all([store.recordView(row.id), store.recordView(row.id)]);

      expect((await store.require(row.id)).viewCount).toBe(2);
    });
  });

  describe('the queries', () => {
    it('pages the whole table by id, across owners, for the storage diet (TASK-117f)', async () => {
      const ids: string[] = [];
      for (let index = 0; index < 5; index += 1) {
        const owner = index % 2 === 0 ? OWNER : OTHER_OWNER;
        // oxlint-disable-next-line no-await-in-loop -- positions must be sequential.
        ids.push((await store.insertAtEnd(newMedia({ ownerId: owner }))).id);
      }

      const seen: string[] = [];
      let after: string | null = null;
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- each page starts after the last.
        const page: MediaRow[] = await store.pageAfter(after, 2);
        seen.push(...page.map((row) => row.id));
        if (page.length < 2) break;
        after = page.at(-1)?.id ?? null;
      }

      expect(seen).toEqual(ids.toSorted());
    });

    it('repoints original_key at a variant and changes nothing else (TASK-117f)', async () => {
      const row = await store.insertAtEnd(newMedia());
      const variant = row.variants.thumb!.key;

      await store.setOriginalKey(row.id, variant);

      const after = await store.require(row.id);
      expect(after.originalKey).toBe(variant);
      expect(after).toMatchObject({
        status: row.status,
        published: row.published,
        variants: row.variants,
        contentHash: row.contentHash,
        originalMime: row.originalMime,
      });
    });

    it('counts pending and approved items against the per-entity limit, not rejected ones', async () => {
      await store.insertAtEnd(newMedia({ status: 'approved' }));
      await store.insertAtEnd(newMedia({ status: 'pending' }));
      await store.insertAtEnd(newMedia({ status: 'rejected' }));

      expect(await store.countFor('business', OWNER, 'image')).toBe(2);
    });

    it('finds a previously rejected hash, and only a rejected one', async () => {
      const rejected = await store.insertAtEnd(newMedia({ status: 'rejected' }));
      const approved = await store.insertAtEnd(newMedia({ status: 'approved' }));

      expect(await store.hasRejected(rejected.contentHash)).toBe(true);
      expect(await store.hasRejected(approved.contentHash)).toBe(false);
    });

    it('ranks popular photos by views within the window', async () => {
      const quiet = await store.insertAtEnd(newMedia());
      const busy = await store.insertAtEnd(newMedia());
      await store.recordView(busy.id);
      await store.recordView(busy.id);

      const ranked = await store.popular('business', OWNER, new Date(Date.now() - 60_000), 10);

      expect(ranked.map((row) => row.id)).toEqual([busy.id, quiet.id]);
    });

    it('excludes anything older than the window', async () => {
      await store.insertAtEnd(newMedia());

      const ranked = await store.popular('business', OWNER, new Date(Date.now() + 60_000), 10);

      expect(ranked).toEqual([]);
    });

    it('reads the moderation queue oldest first', async () => {
      const first = await store.insertAtEnd(newMedia({ status: 'pending' }));
      const second = await store.insertAtEnd(newMedia({ status: 'pending' }));

      const [rows, total] = await store.queue('pending', 10, 0);

      expect(total).toBe(2);
      expect(rows.map((row) => row.id)).toEqual([first.id, second.id]);
    });
  });

  describe('a moderator’s decision on PostgreSQL (prod review of PR #93)', () => {
    function service(storage: FakeStorage): MediaService {
      const config = new FakeConfig();
      return new MediaService(
        store,
        new MediaOwnerRegistry(),
        storage as unknown as StorageService,
        new MediaPublicationService(
          storage as unknown as StorageService,
          config as unknown as ConfigStore,
        ),
        config as unknown as ConfigStore,
        new FakeQueue() as unknown as QueueService,
        new MediaEvents(new FakeEventBus() as unknown as EventBusPublisher),
        { name: 'unused', run: async () => ({ status: 'approved', signals: [] }) },
      );
    }

    it('rejects a published item, which media_published_check refused while the status went first', async () => {
      const row = await store.insertAtEnd(newMedia({ status: 'approved', published: true }));
      const storage = new FakeStorage();
      const key = row.variants.thumb!.key;
      await storage.putObject('private', key, Buffer.from('b'), 'image/webp');
      await storage.putObject('public', key, Buffer.from('b'), 'image/webp');

      await service(storage).decide(row.id, 'rejected', REPORTER, 'Nudity.');

      expect(await store.require(row.id)).toMatchObject({ status: 'rejected', published: false });
      expect(storage.keysIn('public')).toEqual([]);
      expect(storage.keysIn('private')).toEqual([key]);
    });
  });

  describe('reports', () => {
    it('records one, and updates it rather than filing a second', async () => {
      const row = await store.insertAtEnd(newMedia());

      await store.recordReport({
        mediaId: row.id,
        reporterId: REPORTER,
        reason: 'spam',
        detail: null,
      });
      await store.recordReport({
        mediaId: row.id,
        reporterId: REPORTER,
        reason: 'weapon',
        detail: 'A knife.',
      });

      expect(await store.countReports(row.id)).toBe(1);
      const stored = await reports.findOneByOrFail({ mediaId: row.id });
      expect(stored.reason).toBe('weapon');
      expect(stored.detail).toBe('A knife.');
    });

    it('refuses a reason that is prose rather than a key', async () => {
      const row = await store.insertAtEnd(newMedia());

      await expect(
        dataSource.query(
          'INSERT INTO media_reports (media_id, reporter_id, reason) VALUES ($1, $2, $3)',
          [row.id, REPORTER, 'This is very bad!'],
        ),
      ).rejects.toThrow(/media_reports_reason_check/u);
    });

    it('goes away with the media it is about', async () => {
      const row = await store.insertAtEnd(newMedia());
      await store.recordReport({
        mediaId: row.id,
        reporterId: REPORTER,
        reason: 'spam',
        detail: null,
      });

      await store.deleteRow(row.id);

      // A report of a deleted photo is a queue item nobody can act on.
      expect(await reports.count()).toBe(0);
    });
  });

  describe('the data-rights reads', () => {
    it('separates what a person owns from what they uploaded', async () => {
      const theirAlbum = await store.insertAtEnd(
        newMedia({ ownerType: 'profile', ownerId: UPLOADER, uploadedBy: UPLOADER }),
      );
      const onABusiness = await store.insertAtEnd(newMedia({ uploadedBy: UPLOADER }));
      await store.insertAtEnd(newMedia({ uploadedBy: REPORTER }));

      expect((await store.ownedByUser(UPLOADER)).map((row) => row.id)).toEqual([theirAlbum.id]);
      expect((await store.byUploader(UPLOADER)).map((row) => row.id).toSorted()).toEqual(
        [theirAlbum.id, onABusiness.id].toSorted(),
      );
    });

    it('removes every report a person filed, and says how many', async () => {
      const row = await store.insertAtEnd(newMedia());
      await store.recordReport({
        mediaId: row.id,
        reporterId: REPORTER,
        reason: 'spam',
        detail: null,
      });

      expect(await store.deleteReportsBy(REPORTER)).toBe(1);
      expect(await store.deleteReportsBy(REPORTER)).toBe(0);
    });
  });
});
