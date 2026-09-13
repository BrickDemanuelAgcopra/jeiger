/**
 * `group_index`, and P42's second acceptance criterion — **a private group is
 * excluded from the index** (`GRP-2`, `SRCH-1`, PDD §11).
 *
 * The rule itself is pure and is pinned in `packages/contracts/test/group.test.ts`.
 * What this file pins is that the *contributor* applies it, which is a
 * different claim and the one that would fail in production: a `load` that
 * built a document anyway and set `searchable: false` would pass every
 * contracts test and put a private group's name and description in OpenSearch.
 *
 * Four other properties are here because each is a silent failure:
 *
 *  - **`load` answers in the order it was asked, with `null` in the gaps.** The
 *    registry's contract says the array must be the same length as `ids`; a
 *    shorter one silently misaligns every document after it.
 *  - **The document carries no member list**, only a count. §10's first hide
 *    option is the member list, and the index is the store with the loosest
 *    access control in the platform.
 *  - **Every read is batched.** A reindex page is five hundred groups, and a
 *    per-group topic lookup would be a thousand round trips.
 *  - **`scan` ends on a short page**, which is the only reliable end-of-walk
 *    signal for a keyset — and a walk that never ended would make the stale
 *    sweep delete live documents.
 */

import { describe, expect, it, vi } from 'vitest';
import { GROUP_STATUSES } from '@jeiger/contracts';

import { GroupSearchContributor } from '../../../src/modules/group/search/group-search.contributor.js';
import { FakeGroupStore, GROUP, groupRow, OTHER_GROUP } from './support/group-fakes.js';

const CATEGORY = { id: 'cccccccc-0000-4000-8000-000000000001', slug: 'crafts', name: 'Crafts' };
const TOPIC = { id: 'aaaa1111-0000-4000-8000-000000000001', name: 'Bread', slug: 'bread' };

function build(store: FakeGroupStore) {
  const registry = { register: vi.fn() };
  const topics = { assignedToMany: vi.fn(async () => new Map([[GROUP, [TOPIC]]])) };
  const categories = { get: vi.fn(async () => CATEGORY) };
  const locations = {
    ancestors: vi.fn(async () => [
      { id: 'l-country', kind: 'country', code: 'DE', name: 'Germany' },
      { id: 'l-city', kind: 'city', code: null, name: 'Berlin' },
    ]),
  };

  const contributor = new GroupSearchContributor(
    registry as never,
    store as never,
    topics as never,
    categories as never,
    locations as never,
  );

  return { contributor, registry, topics, categories, locations };
}

describe('registration', () => {
  it('claims the `group` index, which nothing has since P21', () => {
    const { contributor, registry } = build(new FakeGroupStore());
    contributor.onModuleInit();

    expect(registry.register).toHaveBeenCalledWith(expect.objectContaining({ index: 'group' }));
  });

  it('ends the keyset walk on a short page and continues on a full one', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ id: GROUP }));
    store.seedGroup(groupRow({ id: OTHER_GROUP, slug: 'other' }));

    const { contributor, registry } = build(store);
    contributor.onModuleInit();
    const source = registry.register.mock.calls[0]?.[0] as {
      scan: (
        cursor: string | null,
        size: number,
      ) => Promise<{ ids: string[]; cursor: string | null }>;
    };

    // A full page carries a cursor; a short one is the end.
    expect(await source.scan(null, 1)).toEqual({ ids: [GROUP], cursor: GROUP });
    expect(await source.scan(GROUP, 5)).toEqual({ ids: [OTHER_GROUP], cursor: null });
    expect(await source.scan(OTHER_GROUP, 5)).toEqual({ ids: [], cursor: null });
  });
});

describe('what is in the index', () => {
  it('EXCLUDES A PRIVATE GROUP — P42’s acceptance criterion', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'private', privacyLocked: true }));
    const { contributor } = build(store);

    // `null` is the registry's instruction to *delete* the document — not
    // `searchable: false`, which would leave the group's name and description
    // in OpenSearch one forgotten filter away from being public.
    expect(await contributor.load([GROUP])).toEqual([null]);
  });

  it('excludes a private group even when it hides nothing', async () => {
    // Privacy is the visibility flag, not the hide options: a private group
    // with an empty `hidden` list is still not a directory entry.
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'private', hiddenSections: [] }));
    const { contributor } = build(store);

    expect(await contributor.load([GROUP])).toEqual([null]);
  });

  it('indexes an approved public group and nothing else', async () => {
    for (const status of GROUP_STATUSES) {
      const store = new FakeGroupStore();
      store.seedGroup(groupRow({ status }));
      const { contributor } = build(store);

      // oxlint-disable-next-line no-await-in-loop -- one case per status
      const [document] = await contributor.load([GROUP]);
      expect(document === null, status).toBe(status !== 'approved');
    }
  });

  it('answers `null` for an id it has never heard of', async () => {
    const { contributor } = build(new FakeGroupStore());
    expect(await contributor.load(['bbbbbbbb-0000-4000-8000-00000000ffff'])).toEqual([null]);
  });

  it('answers in the order it was asked, with `null` in the gaps', async () => {
    // The registry's contract: the array must be the same length as `ids`, and
    // a shorter one silently misaligns every document after it.
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ id: GROUP }));
    const { contributor } = build(store);

    const documents = await contributor.load([
      'bbbbbbbb-0000-4000-8000-00000000ffff',
      GROUP,
      'bbbbbbbb-0000-4000-8000-00000000fffe',
    ]);

    expect(documents).toHaveLength(3);
    expect(documents[0]).toBeNull();
    expect(documents[1]).toMatchObject({ id: GROUP });
    expect(documents[2]).toBeNull();
  });

  it('answers an empty request without touching a store', async () => {
    const store = new FakeGroupStore();
    const { contributor, topics } = build(store);

    expect(await contributor.load([])).toEqual([]);
    expect(topics.assignedToMany).not.toHaveBeenCalled();
  });
});

describe('the document', () => {
  it('carries the two fields the shape reserved for P42, and no roster', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ memberCount: 42 }));
    const { contributor } = build(store);

    const [document] = await contributor.load([GROUP]);

    expect(document).toMatchObject({
      entityType: 'group',
      searchable: true,
      memberCount: 42,
      privacy: 'public',
    });
    // A size is not a roster. Nothing in the document names a member.
    expect(JSON.stringify(document)).not.toContain('userId');
    expect(JSON.stringify(document)).not.toContain('members');
  });

  it('makes the topics findable text as well as ids', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { contributor } = build(store);

    const [document] = await contributor.load([GROUP]);
    expect(document).toMatchObject({ topicIds: [TOPIC.id], keywords: [TOPIC.name] });
  });

  it('resolves the place through `modules/geo` and denormalises country and city', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ locationId: 'l-city' }));
    const { contributor } = build(store);

    const [document] = await contributor.load([GROUP]);
    expect(document).toMatchObject({
      locationId: 'l-city',
      region: 'DE',
      city: 'Berlin',
      locationPath: ['l-country', 'l-city'],
      // A group meets in a city, not at an address, so there is no pin.
      location: null,
    });
  });

  it('stays indexed when its location or category has been removed since', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ locationId: 'gone', categoryId: 'gone-too' }));
    const { contributor, locations, categories } = build(store);
    locations.ancestors.mockRejectedValue(new Error('no such location'));
    categories.get.mockRejectedValue(new Error('merged away'));

    // Losing a filter is better than dropping out of search entirely.
    const [document] = await contributor.load([GROUP]);
    expect(document).toMatchObject({ id: GROUP, region: null, categoryIds: [] });
  });

  it('reads the topics for a whole page in one call', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ id: GROUP }));
    store.seedGroup(groupRow({ id: OTHER_GROUP, slug: 'other' }));
    const { contributor, topics } = build(store);

    await contributor.load([GROUP, OTHER_GROUP]);

    expect(topics.assignedToMany).toHaveBeenCalledTimes(1);
    expect(topics.assignedToMany).toHaveBeenCalledWith('group', [GROUP, OTHER_GROUP]);
  });

  it('resolves one location per distinct place, not one per group', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ id: GROUP, locationId: 'l-city' }));
    store.seedGroup(groupRow({ id: OTHER_GROUP, slug: 'other', locationId: 'l-city' }));
    const { contributor, locations } = build(store);

    await contributor.load([GROUP, OTHER_GROUP]);
    expect(locations.ancestors).toHaveBeenCalledTimes(1);
  });
});
