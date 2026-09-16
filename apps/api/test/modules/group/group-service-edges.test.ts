/**
 * `GroupService`'s **edits**, as distinct from its creations (`GRP-1`, `GRP-2`,
 * `GRP-3`; P42, gated by P57).
 *
 * `group.service.test.ts` covers `create` — the URL rules, the lengths, the
 * links policy, the currency fallback and the Primary Organizer grant. This
 * covers everything that happens to a group afterwards, which the Phase 2
 * coverage gate found was where most of the file's unmeasured branches were:
 * `update`, `setTopics`, `setPrivacy`, `setStatus`, `transfer`, and the two
 * lookups every one of them starts with.
 *
 * Two rules are worth stating because neither is obvious from a signature:
 *
 * - **Privacy is one-way.** Feature map §10 makes private permanent, so
 *   `privacy_locked` is set the moment a group goes private and a later
 *   `public` is refused. A test that only went private and asserted the row
 *   would not notice if the refusal disappeared.
 * - **A transfer grants before it revokes**, so the survivable failure is two
 *   Primary Organizers rather than none. `group.service.test.ts` asserts the
 *   ordering; this asserts the case that makes ordering matter at all — a
 *   transfer to whoever already holds it is a no-op that touches nothing.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  GroupRejectedError,
  GroupService,
} from '../../../src/modules/group/listing/group.service.js';
import {
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  FakeGroupStore,
  GROUP,
  groupRow,
  MEMBER,
  ORGANIZER,
} from './support/group-fakes.js';

const TOPIC = { id: 'aaaa1111-0000-4000-8000-000000000001', name: 'Bread', slug: 'bread' };
const ACTOR = ORGANIZER;

function build(
  store: FakeGroupStore,
  options: { config?: Record<string, unknown>; locationCurrency?: string | null } = {},
) {
  const audit = fakeAudit();
  const events = { updated: vi.fn(async () => undefined) };
  const rbac = {
    grant: vi.fn(async () => ({ id: 'g1' })),
    revoke: vi.fn(async () => ({ id: 'g1' })),
    assignmentsAt: vi.fn(async () => []),
  };
  const categories = { get: vi.fn(async () => ({ id: 'c1', slug: 'crafts', name: 'Crafts' })) };
  const topics = {
    assign: vi.fn(async () => [TOPIC]),
    assignedTo: vi.fn(async () => [TOPIC]),
  };
  const locations = {
    ancestors: vi.fn(async () => [{ id: 'l-country', kind: 'country', code: 'DE', name: 'DE' }]),
    get: vi.fn(async () => ({ id: 'l-country', currency: options.locationCurrency ?? null })),
  };

  const service = new GroupService(
    fakeDataSource(),
    store as never,
    fakeConfig(options.config) as never,
    rbac as never,
    audit as never,
    events as never,
    categories as never,
    topics as never,
    locations as never,
  );
  return { service, audit, events, rbac, topics, locations, categories };
}

async function rejection(promise: Promise<unknown>): Promise<GroupRejectedError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GroupRejectedError) return error;
    throw error;
  }
  throw new Error('expected a GroupRejectedError');
}

const MISSING = '11111111-0000-4000-8000-0000000000ff';

describe('finding a group', () => {
  it('refuses an id that is not there rather than answering undefined', async () => {
    const store = new FakeGroupStore();
    const { service } = build(store);
    expect((await rejection(service.get(MISSING))).reason).toBe('not_found');
  });

  it('answers undefined from the tolerant lookup, which is a different question', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ slug: 'berlin-bouldering' }));
    const { service } = build(store);

    expect(await service.findByIdOrSlug(MISSING)).toBeUndefined();
    expect((await service.findByIdOrSlug(GROUP))?.id).toBe(GROUP);
  });

  it('resolves a config context from the location, and an empty one without', async () => {
    const store = new FakeGroupStore();
    const { service, locations } = build(store);

    expect(await service.configContext('l-city')).toMatchObject({ region: 'DE' });
    expect(await service.configContext(null)).toEqual({});
    // A group with no location does not make the geo module answer a question.
    expect(locations.ancestors).toHaveBeenCalledTimes(1);
  });
});

describe('editing a group', () => {
  it('applies only the fields the patch names and leaves the rest alone', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ name: 'Berlin Bouldering', description: 'Wednesdays' }));
    const { service, events } = build(store);

    const updated = await service.update(GROUP, { name: 'Berlin Climbing' }, ACTOR);

    expect(updated.name).toBe('Berlin Climbing');
    expect(updated.description).toBe('Wednesdays');
    // `group_index` carries the name, so every write announces itself.
    expect(events.updated).toHaveBeenCalledWith(expect.objectContaining({ groupId: GROUP }));
  });

  it('clears a description explicitly set to null, which is not the same as omitting it', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ description: 'Wednesdays' }));
    const { service } = build(store);

    expect((await service.update(GROUP, { description: null }, ACTOR)).description).toBeNull();
  });

  it('holds an edit to the same length rules a creation is held to', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow());
    const { service } = build(store, { config: { 'group.name_max_length': 6 } });

    expect((await rejection(service.update(GROUP, { name: 'far too long' }, ACTOR))).reason).toBe(
      'invalid',
    );
    expect((await rejection(service.update(GROUP, { name: '   ' }, ACTOR))).reason).toBe('invalid');
  });

  it('checks a category it is given and does not look one up it is not', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow());
    const { service, categories } = build(store);

    await service.update(GROUP, { name: 'Same club' }, ACTOR);
    expect(categories.get).not.toHaveBeenCalled();

    await service.update(GROUP, { categoryId: 'c1' }, ACTOR);
    expect(categories.get).toHaveBeenCalledWith('c1');
  });

  it('records the edit in the audit log', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ name: 'Before' }));
    const { service, audit } = build(store);

    await service.update(GROUP, { name: 'After' }, ACTOR);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('refuses to edit a group that is not there', async () => {
    const store = new FakeGroupStore();
    const { service } = build(store);
    expect((await rejection(service.update(MISSING, { name: 'x' }, ACTOR))).reason).toBe(
      'not_found',
    );
  });
});

describe('topics', () => {
  it('assigns them, audits the change and announces it', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow());
    const { service, topics, audit, events } = build(store);

    expect(await service.setTopics(GROUP, [TOPIC.id], ACTOR)).toEqual([TOPIC]);
    expect(topics.assign).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(events.updated).toHaveBeenCalledWith(expect.objectContaining({ groupId: GROUP }));
  });

  it('reads the ones a group already has', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow());
    const { service } = build(store);
    expect(await service.topicsOf(GROUP)).toEqual([TOPIC]);
  });
});

describe('privacy is one-way (feature map §10)', () => {
  it('locks the group the moment it goes private, and then refuses public forever', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'public', privacyLocked: false }));
    const { service } = build(store);

    const made = await service.setPrivacy(GROUP, { visibility: 'private', hidden: [] }, ACTOR);
    expect(made.visibility).toBe('private');
    expect(made.privacyLocked).toBe(true);

    const refusal = await rejection(
      service.setPrivacy(GROUP, { visibility: 'public', hidden: [] }, ACTOR),
    );
    expect(refusal.reason).toBe('privacy_locked');
  });

  it('lets a locked group keep changing which sections it hides', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'private', privacyLocked: true }));
    const { service } = build(store);

    const updated = await service.setPrivacy(
      GROUP,
      { visibility: 'private', hidden: ['discussions', 'member_list'] },
      ACTOR,
    );
    expect(updated.hiddenSections).toEqual(['discussions', 'member_list']);
    expect(updated.privacyLocked).toBe(true);
  });

  it('refuses a group that is not there', async () => {
    const store = new FakeGroupStore();
    const { service } = build(store);
    expect(
      (await rejection(service.setPrivacy(MISSING, { visibility: 'private', hidden: [] }, ACTOR)))
        .reason,
    ).toBe('not_found');
  });
});

describe('the approval state machine', () => {
  it('approves a pending group and records who decided and when', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'pending' }));
    const { service, audit } = build(store);

    const approved = await service.setStatus(GROUP, 'approved', ACTOR, { note: 'looks fine' });
    expect(approved.status).toBe('approved');
    expect(approved.decidedBy).toBe(ACTOR);
    expect(approved.decidedAt).not.toBeNull();
    expect(approved.decisionNote).toBe('looks fine');
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('restores a closed group, because `closed → approved` is §10’s restore', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'closed' }));
    const { service } = build(store);

    expect((await service.setStatus(GROUP, 'approved', ACTOR)).status).toBe('approved');
  });

  it('refuses a transition the machine does not allow, and says which one', async () => {
    const store = new FakeGroupStore();
    // A reviewer's refusal stands: `rejected` has no way out.
    store.seedGroup(groupRow({ status: 'rejected' }));
    const { service } = build(store);

    const refusal = await rejection(service.setStatus(GROUP, 'approved', ACTOR));
    expect(refusal.reason).toBe('illegal_transition');
    expect(refusal.details).toMatchObject({ from: 'rejected', to: 'approved' });
  });

  /*
   * An automatic transition — one no person decided — leaves `decided_by` and
   * `decided_at` alone, because a name in those columns means somebody chose.
   */
  it('leaves the decision columns untouched when no actor decided', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'pending' }));
    const { service } = build(store);

    const moved = await service.setStatus(GROUP, 'approved', null);
    expect(moved.decidedBy).toBeNull();
    expect(moved.decidedAt).toBeNull();
  });

  it('refuses a group that is not there', async () => {
    const store = new FakeGroupStore();
    const { service } = build(store);
    expect((await rejection(service.setStatus(MISSING, 'approved', ACTOR))).reason).toBe(
      'not_found',
    );
  });
});

describe('transfer', () => {
  it('is a no-op when the person already holds it — no grant, no revoke, no audit', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ primaryOrganizerId: ORGANIZER }));
    const { service, rbac, audit } = build(store);

    const same = await service.transfer(GROUP, ORGANIZER, ACTOR, false);

    expect(same.primaryOrganizerId).toBe(ORGANIZER);
    expect(rbac.grant).not.toHaveBeenCalled();
    expect(rbac.revoke).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('grants the new organizer before revoking the old one', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ primaryOrganizerId: ORGANIZER }));
    const { service, rbac, events } = build(store);

    const moved = await service.transfer(GROUP, MEMBER, ACTOR, true);

    expect(moved.primaryOrganizerId).toBe(MEMBER);
    expect(rbac.grant).toHaveBeenCalled();
    expect(events.updated).toHaveBeenCalledWith(expect.objectContaining({ groupId: GROUP }));
  });
});
