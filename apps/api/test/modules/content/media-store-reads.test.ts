/**
 * `MediaStore` — the reads and writes `media.store.test.ts` does not reach:
 * the foreign perceptual match, the transcode and details writes, the data-rights
 * reads, and the optional filters on the gallery and the id list.
 */

import { describe, expect, it } from 'vitest';

import { MediaReportRow } from '../../../src/modules/content/media/entities/media-report.entity.js';
import { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import { MediaStore } from '../../../src/modules/content/media/media.store.js';
import { recordingManager, type RecordingOptions } from '../business/support/recording-manager.js';

const OWNER = '11111111-2222-4333-8444-555555555555';

function store(options: RecordingOptions = {}) {
  const h = recordingManager(options);
  return {
    ...h,
    store: new MediaStore(
      h.manager.getRepository(MediaRow),
      h.manager.getRepository(MediaReportRow),
      h.dataSource,
    ),
  };
}

describe('MediaStore reads and writes', () => {
  it('reports a foreign perceptual match only when a row came back', async () => {
    const found = store({ answers: { getRawOne: { '1': 1 } } });
    expect(await found.store.hasForeignMatch('hash', 'profile', OWNER)).toBe(true);
    expect(found.callsOf('andWhere').map((c) => c.args[1])).toEqual([
      { rejected: 'rejected' },
      { ownerType: 'profile', ownerId: OWNER },
    ]);

    expect(await store().store.hasForeignMatch('hash', 'profile', OWNER)).toBe(false);
    expect(
      await store({ answers: { getRawOne: null } }).store.hasForeignMatch('hash', 'profile', OWNER),
    ).toBe(false);
  });

  it('writes a transcode, details and a deletion by id', async () => {
    const h = store();
    const transcode = {
      variants: {},
      status: 'approved' as const,
      moderation: { decision: 'approve' } as never,
      sensitive: false,
      width: null,
      height: null,
      durationSeconds: 12,
      originalKey: 'media/business/o/m/mp4.mp4',
    };
    await h.store.applyTranscode('m', transcode);
    await h.store.updateDetails('m', { caption: 'Hi' });
    await h.store.deleteRow('m');
    await h.store.deleteReportsFor('m');
    expect(h.callsOf('update').map((c) => c.args)).toEqual([
      [{ id: 'm' }, transcode],
      [{ id: 'm' }, { caption: 'Hi' }],
    ]);
    expect(h.callsOf('delete').map((c) => [c.entity, c.args[0]])).toEqual([
      ['MediaRow', { id: 'm' }],
      ['MediaReportRow', { mediaId: 'm' }],
    ]);
  });

  it('applies a decision through a manager, with and without the sensitive flag', async () => {
    const h = store();
    await h.store.applyDecision(
      'm',
      'approved',
      { decision: 'approve' } as never,
      undefined,
      h.manager,
    );
    await h.store.applyDecision('m', 'rejected', { decision: 'reject' } as never, true);
    const [first, second] = h.callsOf('update').map((c) => c.args[1] as Record<string, unknown>);
    expect(first).not.toHaveProperty('sensitive');
    expect(second?.sensitive).toBe(true);
  });

  it('filters the gallery by status and kind only when asked', async () => {
    const h = store();
    await h.store.gallery({ ownerType: 'business', ownerId: OWNER, limit: 5 });
    await h.store.gallery({
      ownerType: 'business',
      ownerId: OWNER,
      status: 'approved',
      kind: 'video',
      limit: 5,
    });
    const [plain, narrow] = h.callsOf('find').map((c) => (c.args[0] as { where: unknown }).where);
    expect(plain).toEqual({ ownerType: 'business', ownerId: OWNER });
    expect(narrow).toEqual({
      ownerType: 'business',
      ownerId: OWNER,
      status: 'approved',
      kind: 'video',
    });
  });

  it('answers ids for an entity, a profile, or one kind', async () => {
    const h = store({ answers: { 'MediaRow.find': [{ id: 'a' }, { id: 'b' }] } });
    expect(await h.store.profileMediaIds(OWNER)).toEqual(['a', 'b']);
    expect(await h.store.mediaIdsFor('business', OWNER, 'image')).toEqual(['a', 'b']);
    const [profile, kind] = h.callsOf('find').map((c) => (c.args[0] as { where: unknown }).where);
    expect(profile).toEqual({ ownerType: 'profile', ownerId: OWNER });
    expect(kind).toEqual({ ownerType: 'business', ownerId: OWNER, kind: 'image' });
  });

  it('reads and deletes one reporter’s reports', async () => {
    const h = store({ answers: { 'MediaReportRow.find': [{ id: 'r' }], delete: { affected: 2 } } });
    expect(await h.store.reportsBy(OWNER)).toEqual([{ id: 'r' }]);
    expect(await h.store.deleteReportsBy(OWNER)).toBe(2);
    expect(await store({ answers: { delete: {} } }).store.deleteReportsBy(OWNER)).toBe(0);
  });

  it('refuses a report it wrote but cannot read back', async () => {
    const h = store();
    await expect(
      h.store.recordReport({ mediaId: 'm', reporterId: OWNER, reason: 'spam', detail: null }),
    ).rejects.toThrow('The report was written but could not be read back.');
  });
});
