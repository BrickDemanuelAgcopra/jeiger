/**
 * "Legal acceptance recorded" (P90 · `CMS-1`): only the current version can
 * be accepted, under a **shared** lock so it cannot race a publish; accepting
 * twice is one row and one announcement; what is stored names no address.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { CmsDocumentService } from '../../../src/modules/cms/cms-document.service.js';
import type { CmsStore } from '../../../src/modules/cms/cms.store.js';
import { LegalAcceptanceService } from '../../../src/modules/cms/legal-acceptance.service.js';
import { legalBody } from './support/cms-bodies.js';
import {
  FakeCmsStore,
  RecordingAnnouncer,
  RecordingAudit,
  RegionalConfigStore,
} from './support/cms-fakes.js';

const EDITOR = '0e0e0e0e-0000-4000-8000-000000000001';
const USER = '0e0e0e0e-0000-4000-8000-0000000000a1';

describe('LegalAcceptanceService', () => {
  let store: FakeCmsStore;
  let announcer: RecordingAnnouncer;
  let documents: CmsDocumentService;
  let acceptances: LegalAcceptanceService;

  beforeEach(() => {
    store = new FakeCmsStore();
    announcer = new RecordingAnnouncer();
    documents = new CmsDocumentService(
      store as unknown as CmsStore,
      new RegionalConfigStore() as unknown as ConfigStore,
      new RecordingAudit() as unknown as AuditService,
      announcer.asAnnouncer(),
    );
    acceptances = new LegalAcceptanceService(store as unknown as CmsStore, announcer.asAnnouncer());
  });

  const input = (version: number) => ({
    userId: USER,
    kind: 'terms' as const,
    version,
    locale: 'en',
    platform: 'web' as const,
  });

  it('records an acceptance of the current version, under a shared lock', async () => {
    const { id } = await documents.create('legal', 'terms', legalBody(true), EDITOR);
    await documents.publish(id, EDITOR);
    store.locks = [];

    const accepted = await acceptances.accept(input(1), new Date('2026-09-25T12:00:00Z'));
    expect(accepted).toEqual({ kind: 'terms', version: 1, acceptedAt: '2026-09-25T12:00:00.000Z' });
    expect(store.locks).toEqual([{ id, mode: 'share' }]);
    expect(store.state.acceptances).toEqual([
      expect.objectContaining({
        userId: USER,
        kind: 'terms',
        version: 1,
        locale: 'en',
        platform: 'web',
      }),
    ]);
    expect(Object.keys(store.state.acceptances[0] ?? {}).toSorted()).toEqual(
      ['acceptedAt', 'id', 'kind', 'locale', 'platform', 'userId', 'version'].toSorted(),
    );
    expect(announcer.acceptances).toEqual([{ userId: USER, kind: 'terms', version: 1 }]);
  });

  it('is idempotent: a second acceptance is the first row, announced once', async () => {
    const { id } = await documents.create('legal', 'terms', legalBody(true), EDITOR);
    await documents.publish(id, EDITOR);

    const first = await acceptances.accept(input(1), new Date('2026-09-25T12:00:00Z'));
    const second = await acceptances.accept(input(1), new Date('2026-09-26T12:00:00Z'));
    expect(second).toEqual(first);
    expect(store.state.acceptances).toHaveLength(1);
    expect(announcer.acceptances).toHaveLength(1);
  });

  it('refuses a version that is not current, saying which is', async () => {
    const { id } = await documents.create('legal', 'terms', legalBody(true), EDITOR);
    await documents.publish(id, EDITOR);
    await documents.saveDraft(id, legalBody(true, 'Be kinder.'), EDITOR);
    await documents.publish(id, EDITOR);

    await expect(acceptances.accept(input(1))).rejects.toMatchObject({
      reason: 'version_not_current',
      details: { currentVersion: 2 },
    });
    await expect(acceptances.accept(input(3))).rejects.toMatchObject({
      reason: 'version_not_current',
    });
    expect(store.state.acceptances).toEqual([]);
    expect(announcer.acceptances).toEqual([]);
  });

  it('refuses any version of a document that is not live', async () => {
    await expect(acceptances.accept(input(1))).rejects.toMatchObject({
      reason: 'version_not_current',
      details: { currentVersion: null },
    });
    const { id } = await documents.create('legal', 'terms', legalBody(true), EDITOR);
    await documents.publish(id, EDITOR);
    await documents.unpublish(id, EDITOR);
    await expect(acceptances.accept(input(1))).rejects.toMatchObject({
      reason: 'version_not_current',
    });
  });
});
