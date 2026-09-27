/**
 * `PortfolioStore` and `BusinessPostStore` — the branches around their SQL.
 *
 * The statements themselves run in `business-page.integration.test.ts`. What a
 * recorded manager can show: a batch read of nothing never reaches the
 * database, items are grouped by album in the order they came back, an empty
 * replacement deletes without inserting, and a conditional claim answers
 * `true` only when its CTE returned the row.
 */

import { describe, expect, it } from 'vitest';

import { BusinessPostStore } from '../../../src/modules/business/posts/business-post.store.js';
import { PortfolioStore } from '../../../src/modules/business/portfolio/portfolio.store.js';
import { BUSINESS, OWNER } from './support/fakes.js';
import { recordingManager, type RecordingOptions } from './support/recording-manager.js';

function portfolio(options: RecordingOptions = {}) {
  const h = recordingManager(options);
  const repository = h.manager.getRepository('PortfolioItemRow');
  const albums = h.manager.getRepository('PortfolioAlbumRow');
  return { ...h, store: new PortfolioStore(albums as never, repository as never, h.dataSource) };
}

function posts(options: RecordingOptions = {}) {
  const h = recordingManager(options);
  return {
    ...h,
    store: new BusinessPostStore(h.manager.getRepository('BusinessPostRow') as never, h.dataSource),
  };
}

describe('PortfolioStore', () => {
  it('inserts, finds, locks and updates an album', async () => {
    const h = portfolio({ answers: { findOne: { id: 'a' } } });
    expect(await h.store.insertAlbum({ title: 't' })).toEqual({ title: 't' });
    expect(await h.store.findAlbum('a')).toEqual({ id: 'a' });
    expect(await h.store.lockAlbum('a', h.manager)).toEqual({ id: 'a' });
    expect(h.callsOf('findOne')[1]?.args[0]).toMatchObject({
      lock: { mode: 'pessimistic_write' },
    });
    await h.store.updateAlbum('a', { position: 2 }, h.manager);
    expect(h.callsOf('update')[0]?.args).toEqual([{ id: 'a' }, { position: 2 }]);
  });

  it('lists and counts a listing’s albums', async () => {
    const h = portfolio({ answers: { find: [{ id: 'a' }], countBy: 3 } });
    expect(await h.store.listAlbums(BUSINESS, ['draft'])).toEqual([{ id: 'a' }]);
    expect(await h.store.countAlbums(BUSINESS)).toBe(3);
  });

  it('groups items by album and never reads for no albums', async () => {
    const h = portfolio({
      answers: {
        find: [
          { albumId: 'a', position: 0 },
          { albumId: 'b', position: 0 },
          { albumId: 'a', position: 1 },
        ],
      },
    });
    expect((await h.store.itemsFor([])).size).toBe(0);
    expect(h.calls).toHaveLength(0);

    const grouped = await h.store.itemsFor(['a', 'b']);
    expect(grouped.get('a')?.map((item) => item.position)).toEqual([0, 1]);
    expect(grouped.get('b')).toHaveLength(1);
  });

  it('replaces items whole, numbering them, and inserts nothing for none', async () => {
    const h = portfolio();
    await h.store.replaceItems('a', [], h.manager);
    expect(h.callsOf('save')).toHaveLength(0);

    await h.store.replaceItems('a', [{ mediaId: 'm1' }, { mediaId: 'm2' }], h.manager);
    expect(h.callsOf('save')[0]?.args[0]).toEqual([
      { mediaId: 'm1', albumId: 'a', position: 0 },
      { mediaId: 'm2', albumId: 'a', position: 1 },
    ]);
  });

  it('detaches an author and counts the rows, zero when the driver says nothing', async () => {
    const counted = portfolio({ answers: { update: { affected: 2 } } });
    expect(await counted.store.detachAuthor(OWNER, counted.manager)).toBe(2);
    const silent = portfolio({ answers: { update: {} } });
    expect(await silent.store.detachAuthor(OWNER, silent.manager)).toBe(0);
  });
});

describe('BusinessPostStore', () => {
  it('inserts, finds, locks and updates', async () => {
    const h = posts({ answers: { findOne: { id: 'p' } } });
    expect(await h.store.insert({ title: 't' })).toEqual({ title: 't' });
    expect(await h.store.find('p')).toEqual({ id: 'p' });
    expect(await h.store.lock('p', h.manager)).toEqual({ id: 'p' });
    await h.store.update('p', { title: 'u' }, h.manager);
    expect(h.callsOf('update')[0]?.args).toEqual([{ id: 'p' }, { title: 'u' }]);
  });

  it('claims for publish and expiry only when the CTE returned the row', async () => {
    const now = new Date(0);
    const won = posts({ query: [[{ id: 'p' }], [{ id: 'p' }]] });
    expect(await won.store.claimForPublish('p', null, now, won.manager)).toBe(true);
    expect(won.callsOf('query')[0]?.args[1]).toEqual(['p', null, now]);
    expect(await won.store.claimForExpiry('p', now, won.manager)).toBe(true);

    const lost = posts({ query: [[], []] });
    expect(await lost.store.claimForPublish('p', now, now, lost.manager)).toBe(false);
    expect(await lost.store.claimForExpiry('p', now, lost.manager)).toBe(false);
  });

  it('pages a listing and the review queue', async () => {
    const h = posts({ answers: { findAndCount: [[{ id: 'p' }], 1], countBy: 4 } });
    expect(await h.store.listForBusiness(BUSINESS, ['published'], { limit: 5, offset: 0 })).toEqual(
      { items: [{ id: 'p' }], total: 1 },
    );
    expect(await h.store.listForReview('pending', { limit: 5, offset: 5 })).toEqual({
      items: [{ id: 'p' }],
      total: 1,
    });
    expect(await h.store.countLive(BUSINESS)).toBe(4);
  });

  it('asks the sweep’s two questions', async () => {
    const h = posts({ answers: { getMany: [{ id: 'due' }] } });
    expect(await h.store.duePublish(new Date(0), 10)).toEqual([{ id: 'due' }]);
    expect(await h.store.dueExpiry(new Date(0), 10)).toEqual([{ id: 'due' }]);
    expect(h.callsOf('take').map((call) => call.args[0])).toEqual([10, 10]);
  });

  it('detaches an author', async () => {
    const counted = posts({ answers: { update: { affected: 1 } } });
    expect(await counted.store.detachAuthor(OWNER, counted.manager)).toBe(1);
    const silent = posts({ answers: { update: {} } });
    expect(await silent.store.detachAuthor(OWNER, silent.manager)).toBe(0);
  });
});
