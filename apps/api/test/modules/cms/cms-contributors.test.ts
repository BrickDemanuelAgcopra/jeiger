/**
 * The CMS's two registry contributions (P90 · `CMS-1`): `AUTH-6` over legal
 * acceptances (exported whole, erased whole), and who may upload and see `cms`
 * media (an editor; anybody once the document was ever published).
 */

import { describe, expect, it } from 'vitest';

import type { DataRightsRegistry } from '../../../src/infra/data-rights/data-rights.registry.js';
import type { DataRightsContributor } from '../../../src/infra/data-rights/data-rights.types.js';
import type { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { CmsDataRightsContributor } from '../../../src/modules/cms/cms-data-rights.contributor.js';
import { CmsMediaOwnerContributor } from '../../../src/modules/cms/cms-media-owner.contributor.js';
import type { CmsStore } from '../../../src/modules/cms/cms.store.js';
import { pageBody } from './support/cms-bodies.js';
import { FakeCmsStore } from './support/cms-fakes.js';

const USER = '0e0e0e0e-0000-4000-8000-0000000000a1';
const OTHER = '0e0e0e0e-0000-4000-8000-0000000000a2';
const EDITOR = '0e0e0e0e-0000-4000-8000-000000000001';

describe('CmsDataRightsContributor', () => {
  it('exports an account’s acceptances and erases them, and nobody else’s', async () => {
    const store = new FakeCmsStore();
    const registered: DataRightsContributor[] = [];
    const registry = {
      register: (entry: DataRightsContributor) => registered.push(entry),
    } as unknown as DataRightsRegistry;
    new CmsDataRightsContributor(registry, store as unknown as CmsStore).onModuleInit();
    const at = new Date('2026-09-25T12:00:00Z');
    await store.accept(
      { userId: USER, kind: 'terms', version: 1, locale: 'en', platform: 'ios' },
      at,
    );
    await store.accept(
      { userId: USER, kind: 'privacy', version: 2, locale: null, platform: null },
      at,
    );
    await store.accept(
      { userId: OTHER, kind: 'terms', version: 1, locale: 'en', platform: 'web' },
      at,
    );

    const contributor = registered.find((entry) => entry.name === 'legal_acceptances');
    expect(contributor).toBeDefined();
    expect(await contributor?.exportFor(USER)).toEqual({
      legalAcceptances: [
        { kind: 'privacy', version: 2, locale: null, platform: null, acceptedAt: at.toISOString() },
        { kind: 'terms', version: 1, locale: 'en', platform: 'ios', acceptedAt: at.toISOString() },
      ],
    });
    expect(await contributor?.erase(USER)).toEqual({
      removed: { legal_acceptances: 2 },
      retained: {},
    });
    expect(store.state.acceptances.map((row) => row.userId)).toEqual([OTHER]);
  });
});

const principal = (id: string) => ({ id }) as Principal;

describe('CmsMediaOwnerContributor', () => {
  async function setup(granted: Record<string, readonly string[]>) {
    const store = new FakeCmsStore();
    const rbac = {
      can: async (userId: string, permission: string) =>
        granted[userId]?.includes(permission) === true,
    } as unknown as RbacService;
    const registry = new MediaOwnerRegistry();
    const contributor = new CmsMediaOwnerContributor(registry, rbac, store as unknown as CmsStore);
    contributor.onModuleInit();
    const row = await store.insertDraft({
      type: 'page',
      key: 'about',
      draftJson: pageBody(),
      updatedBy: EDITOR,
    });
    if (row === undefined) throw new Error('fixture');
    return { store, contributor, id: row.id };
  }

  it('lets an editor manage media on a document that exists, and nobody else', async () => {
    const { contributor, id } = await setup({ [EDITOR]: ['permission.cms.manage'] });
    expect(await contributor.canManage(principal(EDITOR), id)).toBe(true);
    expect(await contributor.canManage(principal(USER), id)).toBe(false);
    expect(await contributor.canManage(principal(EDITOR), OTHER)).toBe(false);
  });

  it('shows a draft’s images to a CMS reader only, and a published document’s to anybody', async () => {
    const { contributor, store, id } = await setup({ [EDITOR]: ['permission.cms.read'] });
    expect(await contributor.isVisible(null, id)).toBe(false);
    expect(await contributor.isVisible(principal(USER), id)).toBe(false);
    expect(await contributor.isVisible(principal(EDITOR), id)).toBe(true);

    await store.forceLive(id, pageBody(), 1, new Date());
    expect(await contributor.isVisible(null, id)).toBe(true);
    await store.setUnpublished(id);
    expect(await contributor.isVisible(null, id)).toBe(true);
    expect(await contributor.isVisible(null, OTHER)).toBe(false);
  });
});
