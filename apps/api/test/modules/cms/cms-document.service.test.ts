/**
 * The console's writes (P90 · `CMS-1`; ADR-116 §1–§3): a draft is not live,
 * a publish freezes a numbered revision and makes it live, and only a commit
 * announces anything — a publish whose transaction rolls back revalidates
 * nothing.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { CmsDocumentService } from '../../../src/modules/cms/cms-document.service.js';
import { CmsRejectedError } from '../../../src/modules/cms/cms-errors.js';
import type { CmsStore } from '../../../src/modules/cms/cms.store.js';
import { legalBody, menuBody, navItem, pageBody } from './support/cms-bodies.js';
import {
  FakeCmsStore,
  RecordingAnnouncer,
  RecordingAudit,
  RegionalConfigStore,
} from './support/cms-fakes.js';

const EDITOR = '0e0e0e0e-0000-4000-8000-000000000001';

async function rejection(promise: Promise<unknown>): Promise<CmsRejectedError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CmsRejectedError);
  return error as CmsRejectedError;
}

describe('CmsDocumentService', () => {
  let store: FakeCmsStore;
  let audit: RecordingAudit;
  let announcer: RecordingAnnouncer;
  let config: RegionalConfigStore;
  let service: CmsDocumentService;

  beforeEach(() => {
    store = new FakeCmsStore();
    audit = new RecordingAudit();
    announcer = new RecordingAnnouncer();
    config = new RegionalConfigStore();
    service = new CmsDocumentService(
      store as unknown as CmsStore,
      config as unknown as ConfigStore,
      audit as unknown as AuditService,
      announcer.asAnnouncer(),
    );
  });

  describe('create', () => {
    it('stores a draft that is not live, and audits it', async () => {
      const created = await service.create('page', 'about', pageBody(), EDITOR);
      expect(created.status).toBe('draft');
      expect(created.published).toBeNull();
      expect(created.hasUnpublishedChanges).toBe(true);
      // P90c: the console splits a type's nodes by the draft's kind.
      expect(created.kind).toBe('about');
      expect(audit.records).toEqual([{ action: 'cms.document.create', entityId: created.id }]);
      expect(announcer.changes).toEqual([]);
    });

    it('refuses a key that does not fit the type, with field errors', async () => {
      const error = await rejection(service.create('page', 'About Us', pageBody(), EDITOR));
      expect(error.reason).toBe('invalid');
      expect(error.details?.['fieldErrors']).toEqual([expect.objectContaining({ field: 'key' })]);
      const legal = await rejection(service.create('legal', 'cookies', legalBody(false), EDITOR));
      expect(legal.reason).toBe('invalid');
    });

    it('refuses a body that does not fit, naming the field under draft', async () => {
      const error = await rejection(
        service.create('page', 'about', { ...pageBody(), locales: {} }, EDITOR),
      );
      expect(error.details?.['fieldErrors']).toEqual([
        expect.objectContaining({ field: 'draft.locales' }),
      ]);
      expect(store.state.documents.size).toBe(0);
    });

    it('refuses a second document with the same type and key', async () => {
      await service.create('page', 'about', pageBody(), EDITOR);
      const error = await rejection(service.create('page', 'about', pageBody(), EDITOR));
      expect(error.reason).toBe('document_exists');
    });
  });

  describe('publish', () => {
    it('freezes the draft as revision 1, makes it live and then announces it', async () => {
      const { id } = await service.create('page', 'about', pageBody(), EDITOR);
      const published = await service.publish(id, EDITOR, new Date('2026-09-25T10:00:00Z'));

      expect(published.status).toBe('published');
      expect(published.publishedVersion).toBe(1);
      expect(published.hasUnpublishedChanges).toBe(false);
      expect(published.revisions).toEqual([
        expect.objectContaining({ version: 1, requiresAcceptance: false }),
      ]);
      expect(announcer.changes).toEqual([
        { id, type: 'page', key: 'about', action: 'published', version: 1 },
      ]);
    });

    it('numbers each publish from the parent’s sequence', async () => {
      const { id } = await service.create('page', 'about', pageBody(), EDITOR);
      await service.publish(id, EDITOR);
      await service.saveDraft(id, pageBody({ noindex: true }), EDITOR);
      const second = await service.publish(id, EDITOR);
      expect(second.publishedVersion).toBe(2);
      expect(second.revisions.map((revision) => revision.version)).toEqual([2, 1]);
    });

    it('announces nothing when the transaction rolls back', async () => {
      const { id } = await service.create('page', 'about', pageBody(), EDITOR);
      audit.failNext = true;
      await expect(service.publish(id, EDITOR)).rejects.toThrow('audit write failed');

      expect(announcer.changes).toEqual([]);
      const row = await store.findById(id);
      expect(row?.status).toBe('draft');
      expect(row?.versionSeq).toBe(0);
      expect(store.state.revisions).toEqual([]);
    });

    it('refuses a draft without the platform’s default language, naming every place', async () => {
      const { id } = await service.create(
        'nav_menu',
        'web',
        menuBody([navItem('home'), navItem('talk', { labels: { es: 'Charla' } })]),
        EDITOR,
      );
      const error = await rejection(service.publish(id, EDITOR));
      expect(error.reason).toBe('invalid');
      expect(error.details?.['fieldErrors']).toEqual([
        expect.objectContaining({ field: 'items.1.labels', code: 'missing_default_locale' }),
      ]);
      expect(announcer.changes).toEqual([]);
    });

    it('follows the configured default language, not English', async () => {
      config.global = 'es';
      const { id } = await service.create('page', 'about', pageBody(), EDITOR);
      expect((await rejection(service.publish(id, EDITOR))).reason).toBe('invalid');
    });

    it('refuses to publish what is already live', async () => {
      const { id } = await service.create('page', 'about', pageBody(), EDITOR);
      await service.publish(id, EDITOR);
      expect((await rejection(service.publish(id, EDITOR))).reason).toBe('nothing_to_publish');
    });

    it('records a legal version’s requiresAcceptance on its revision', async () => {
      const { id } = await service.create('legal', 'terms', legalBody(true), EDITOR);
      const published = await service.publish(id, EDITOR);
      expect(published.revisions[0]?.requiresAcceptance).toBe(true);
    });
  });

  describe('unpublish, restore and delete', () => {
    it('takes a document down, keeps its revisions and announces it', async () => {
      const { id } = await service.create('page', 'about', pageBody(), EDITOR);
      await service.publish(id, EDITOR);
      const down = await service.unpublish(id, EDITOR);
      expect(down.status).toBe('unpublished');
      expect(down.published).toBeNull();
      expect(down.revisions).toHaveLength(1);
      expect(announcer.changes.at(-1)).toMatchObject({ action: 'unpublished', version: null });
    });

    it('refuses to unpublish what is not live', async () => {
      const { id } = await service.create('page', 'about', pageBody(), EDITOR);
      expect((await rejection(service.unpublish(id, EDITOR))).reason).toBe('not_published');
    });

    it('restores a revision into the draft without touching what is live', async () => {
      const { id } = await service.create('page', 'about', pageBody(), EDITOR);
      await service.publish(id, EDITOR);
      await service.saveDraft(id, pageBody({ noindex: true }), EDITOR);
      await service.publish(id, EDITOR);

      const restored = await service.restore(id, 1, EDITOR);
      expect(restored.draft).toEqual(pageBody());
      expect(restored.publishedVersion).toBe(2);
      expect((restored.published as { noindex: boolean }).noindex).toBe(true);
      expect(announcer.changes).toHaveLength(2);
    });

    it('deletes a draft, and refuses to delete anything that was ever published', async () => {
      const draft = await service.create('page', 'draft-only', pageBody(), EDITOR);
      await service.delete(draft.id, EDITOR);
      expect(store.state.documents.has(draft.id)).toBe(false);

      const { id } = await service.create('legal', 'terms', legalBody(true), EDITOR);
      await service.publish(id, EDITOR);
      await service.unpublish(id, EDITOR);
      expect((await rejection(service.delete(id, EDITOR))).reason).toBe('published_document');
    });

    it('answers not_found for an id that is not there', async () => {
      const missing = '0e0e0e0e-0000-4000-8000-00000000ffff';
      expect((await rejection(service.publish(missing, EDITOR))).reason).toBe('not_found');
      expect((await rejection(service.detail(missing))).reason).toBe('not_found');
    });
  });

  describe('acceptance counts', () => {
    it('counts per published version and names nobody', async () => {
      const { id } = await service.create('legal', 'terms', legalBody(true), EDITOR);
      await service.publish(id, EDITOR);
      await store.accept(
        { userId: EDITOR, kind: 'terms', version: 1, locale: 'en', platform: 'web' },
        new Date(),
      );
      const counts = await service.acceptanceCounts('terms');
      expect(counts.versions).toEqual([
        expect.objectContaining({ version: 1, requiresAcceptance: true, acceptances: 1 }),
      ]);
      expect(JSON.stringify(counts)).not.toContain(EDITOR);
      expect((await service.acceptanceCounts('privacy')).versions).toEqual([]);
    });
  });
});
