/**
 * The group aggregate's own rules (`GRP-1`, `GRP-3`).
 *
 * Six decisions, and every one of them is a place `GroupService` deliberately
 * differs from `BusinessService` or does something the database cannot:
 *
 *  - **a chosen URL is validated and a collision is *refused***, where a
 *    business's is derived and silently suffixed — somebody who asked for
 *    `berlin-bouldering` and got `berlin-bouldering-2` would put the first in
 *    their flyer;
 *  - **the fallback still suffixes**, because a group created from a form that
 *    did not ask for a URL must still get one;
 *  - **the allowed-domain policy refuses rather than strips**, because a link
 *    an organizer typed and cannot see on their own page is a bug report;
 *  - **the creator becomes Primary Organizer**, granted after the commit, and a
 *    grant that fails leaves a group an administrator can force-transfer rather
 *    than a create that rolled back;
 *  - **a transfer grants before it revokes**, so the survivable failure is two
 *    organizers rather than none;
 *  - **every write publishes `group.updated`**, because `group_index` carries
 *    the name, the description, the topics and the member count.
 */

import { describe, expect, it, vi } from 'vitest';

import { RoleGrantRejectedError } from '../../../src/modules/config/rbac/rbac.types.js';
import {
  GroupRejectedError,
  GroupService,
  slugifyGroupName,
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

interface Options {
  readonly config?: Record<string, unknown>;
  readonly grantFails?: Error;
  readonly assignments?: { id: string; userId: string; role: string }[];
  readonly currency?: string | null;
}

function build(store: FakeGroupStore, options: Options = {}) {
  const audit = fakeAudit();
  const events = { updated: vi.fn(async () => undefined) };
  const rbac = {
    grant: vi.fn(async () => {
      if (options.grantFails !== undefined) throw options.grantFails;
      return { id: 'g1' };
    }),
    revoke: vi.fn(async () => ({ id: 'g1' })),
    assignmentsAt: vi.fn(async () => options.assignments ?? []),
  };
  const categories = { get: vi.fn(async () => ({ id: 'c1', slug: 'crafts', name: 'Crafts' })) };
  const topics = {
    assign: vi.fn(async () => [TOPIC]),
    assignedTo: vi.fn(async () => []),
  };
  const locations = {
    ancestors: vi.fn(async () => [{ id: 'l-country', kind: 'country', code: 'DE', name: 'DE' }]),
    get: vi.fn(async () => ({ id: 'l-country', currency: options.currency ?? null })),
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

  return { service, audit, events, rbac, categories, topics, locations };
}

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as GroupRejectedError).reason;
  }
  throw new Error('expected a rejection');
}

const CREATE = { name: 'Tuesday Bakers' };

describe('slugifyGroupName', () => {
  it('folds accents, drops apostrophes and hyphenates the rest', () => {
    expect(slugifyGroupName('Café Crème & Croissants')).toBe('cafe-creme-croissants');
    expect(slugifyGroupName('Joe’s Bakers')).toBe('joes-bakers');
    expect(slugifyGroupName('  --Bread--  ')).toBe('bread');
  });

  it('answers empty for a name with nothing sluggable in it', () => {
    // The caller substitutes `group`; the function does not invent a word.
    expect(slugifyGroupName('！！！')).toBe('');
  });
});

describe('the chosen URL (§10, "custom URL … slug rules")', () => {
  it('takes the one the organizer asked for', async () => {
    const store = new FakeGroupStore();
    const { service } = build(store);

    const row = await service.create({ ...CREATE, slug: 'bakers' }, ORGANIZER, null, 'pending');
    expect(row.slug).toBe('bakers');
  });

  it('lower-cases and trims it', async () => {
    const store = new FakeGroupStore();
    const { service } = build(store);

    expect(
      (await service.create({ ...CREATE, slug: '  BAKERS ' }, ORGANIZER, null, 'pending')).slug,
    ).toBe('bakers');
  });

  it('REFUSES a collision rather than suffixing it', async () => {
    // The difference from `BusinessService.uniqueSlug`, and the reason: somebody
    // who asked for a URL and silently got a different one would put the first
    // in their flyer.
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ slug: 'bakers' }));
    const { service } = build(store);

    expect(
      await reasonOf(() =>
        service.create({ ...CREATE, slug: 'bakers' }, ORGANIZER, null, 'pending'),
      ),
    ).toBe('slug_taken');
  });

  it.each([
    ['My Group!', 'malformed'],
    ['-leading', 'malformed'],
    ['ab', 'too_short'],
    ['a'.repeat(81), 'too_long'],
  ])('refuses %s', async (slug, _problem) => {
    const { service } = build(new FakeGroupStore());
    expect(
      await reasonOf(() => service.create({ ...CREATE, slug }, ORGANIZER, null, 'pending')),
    ).toBe('slug_invalid');
  });

  it('honours a reserved list an administrator wrote', async () => {
    const { service } = build(new FakeGroupStore(), {
      config: { 'group.slug_rules': { minLength: 3, maxLength: 80, reserved: ['admin'] } },
    });

    expect(
      await reasonOf(() =>
        service.create({ ...CREATE, slug: 'admin' }, ORGANIZER, null, 'pending'),
      ),
    ).toBe('slug_invalid');
  });

  it('derives one from the name when the form did not ask', async () => {
    const { service } = build(new FakeGroupStore());
    expect((await service.create(CREATE, ORGANIZER, null, 'pending')).slug).toBe('tuesday-bakers');
  });

  it('suffixes the *derived* one on a collision, because nobody typed it', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ slug: 'tuesday-bakers' }));
    const { service } = build(store);

    expect((await service.create(CREATE, ORGANIZER, null, 'pending')).slug).toBe(
      'tuesday-bakers-2',
    );
  });

  it('falls back to `group` for a name with nothing sluggable in it', async () => {
    const { service } = build(new FakeGroupStore());
    expect((await service.create({ name: '！！！' }, ORGANIZER, null, 'pending')).slug).toBe(
      'group',
    );
  });
});

describe('lengths and links', () => {
  it('refuses a name over `group.name_max_length`', async () => {
    const { service } = build(new FakeGroupStore(), { config: { 'group.name_max_length': 8 } });
    expect(await reasonOf(() => service.create(CREATE, ORGANIZER, null, 'pending'))).toBe(
      'invalid',
    );
  });

  it('refuses an empty name', async () => {
    const { service } = build(new FakeGroupStore());
    expect(await reasonOf(() => service.create({ name: '   ' }, ORGANIZER, null, 'pending'))).toBe(
      'invalid',
    );
  });

  it('refuses a description over `group.description_max_length`', async () => {
    const { service } = build(new FakeGroupStore(), {
      config: { 'group.description_max_length': 100 },
    });
    expect(
      await reasonOf(() =>
        service.create({ ...CREATE, description: 'x'.repeat(101) }, ORGANIZER, null, 'pending'),
      ),
    ).toBe('invalid');
  });

  it('refuses more links than `group.max_social_links`', async () => {
    const { service } = build(new FakeGroupStore(), { config: { 'group.max_social_links': 1 } });
    expect(
      await reasonOf(() =>
        service.create(
          {
            ...CREATE,
            socialLinks: [
              { label: 'a', url: 'https://a.test' },
              { label: 'b', url: 'https://b.test' },
            ],
          },
          ORGANIZER,
          null,
          'pending',
        ),
      ),
    ).toBe('invalid');
  });

  it('refuses a link the policy does not allow, naming it', async () => {
    // Refused rather than stripped: a link an organizer typed and cannot see on
    // their own page is a bug report.
    const { service } = build(new FakeGroupStore(), {
      config: { 'group.allowed_domains': { schemes: ['https'], hosts: ['allowed.test'] } },
    });

    try {
      await service.create(
        { ...CREATE, socialLinks: [{ label: 'x', url: 'https://elsewhere.test' }] },
        ORGANIZER,
        null,
        'pending',
      );
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({
        reason: 'link_refused',
        details: { url: 'https://elsewhere.test' },
      });
    }
  });

  it('accepts a subdomain of an allowed host', async () => {
    const { service } = build(new FakeGroupStore(), {
      config: { 'group.allowed_domains': { schemes: ['https'], hosts: ['allowed.test'] } },
    });

    const row = await service.create(
      { ...CREATE, socialLinks: [{ label: 'x', url: 'https://www.allowed.test/p' }] },
      ORGANIZER,
      null,
      'pending',
    );
    expect(row.socialLinks).toHaveLength(1);
  });
});

describe('currency', () => {
  it('takes what the caller gave', async () => {
    const { service } = build(new FakeGroupStore());
    expect(
      (await service.create({ ...CREATE, currency: 'GBP' }, ORGANIZER, null, 'pending')).currency,
    ).toBe('GBP');
  });

  it('takes the location’s when the caller gave none', async () => {
    const { service } = build(new FakeGroupStore(), { currency: 'EUR' });
    expect(
      (await service.create({ ...CREATE, locationId: 'l-country' }, ORGANIZER, null, 'pending'))
        .currency,
    ).toBe('EUR');
  });

  it('falls back to the platform default rather than failing', async () => {
    const store = new FakeGroupStore();
    const { service, locations } = build(store);
    locations.ancestors.mockRejectedValue(new Error('geo unavailable'));

    expect(
      (await service.create({ ...CREATE, locationId: 'gone' }, ORGANIZER, null, 'pending'))
        .currency,
    ).toBe('USD');
  });
});

describe('the creator becomes Primary Organizer', () => {
  it('grants the role after the row commits', async () => {
    const store = new FakeGroupStore();
    const { service, rbac } = build(store);

    const row = await service.create(CREATE, ORGANIZER, null, 'pending');

    expect(rbac.grant).toHaveBeenCalledWith(
      { userId: ORGANIZER, role: 'group.primary_organizer', scopeId: row.id },
      ORGANIZER,
    );
    expect(row.primaryOrganizerId).toBe(ORGANIZER);
  });

  it('still creates the group when the grant fails, so an admin can force-transfer', async () => {
    const store = new FakeGroupStore();
    const { service } = build(store, { grantFails: new Error('rbac unavailable') });

    // A create that rolled back would lose the work; an ownerless group is
    // recoverable through `POST /admin/groups/:groupId/transfer`.
    expect((await service.create(CREATE, ORGANIZER, null, 'pending')).id).toBeDefined();
  });

  it('tolerates a redelivered grant', async () => {
    const store = new FakeGroupStore();
    const { service } = build(store, {
      grantFails: new RoleGrantRejectedError('already_granted', 'held'),
    });

    expect((await service.create(CREATE, ORGANIZER, null, 'pending')).id).toBeDefined();
  });

  it('assigns the topics after the group exists', async () => {
    const store = new FakeGroupStore();
    const { service, topics } = build(store);

    const row = await service.create(
      { ...CREATE, topicIds: [TOPIC.id] },
      ORGANIZER,
      null,
      'pending',
    );
    expect(topics.assign).toHaveBeenCalledWith('group', row.id, [TOPIC.id]);
  });

  it('publishes `group.updated` so the index sees it', async () => {
    const store = new FakeGroupStore();
    const { service, events } = build(store);

    await service.create(CREATE, ORGANIZER, null, 'pending');
    expect(events.updated).toHaveBeenCalledWith(
      expect.objectContaining({ change: 'group', actorId: ORGANIZER }),
    );
  });
});

describe('editing', () => {
  it('patches only what was sent, and audits before and after', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service, audit } = build(store);

    const row = await service.update(GROUP, { description: null }, ORGANIZER);

    expect(row).toMatchObject({ name: 'Tuesday Bakers', description: null });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'group.update',
        before: expect.objectContaining({ description: 'We bake on Tuesdays.' }),
        after: expect.objectContaining({ description: null }),
      }),
      expect.anything(),
    );
  });

  it('lets a group keep its own URL on a rename', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ slug: 'bakers' }));
    const { service } = build(store);

    expect((await service.update(GROUP, { slug: 'bakers' }, ORGANIZER)).slug).toBe('bakers');
  });

  it('is a 404 for a group that does not exist', async () => {
    const { service } = build(new FakeGroupStore());
    expect(await reasonOf(() => service.update(GROUP, { name: 'x' }, ORGANIZER))).toBe('not_found');
  });

  it('replaces the topics through `modules/taxonomy` and announces it', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service, topics, events, audit } = build(store);

    await service.setTopics(GROUP, [TOPIC.id], ORGANIZER);

    expect(topics.assign).toHaveBeenCalledWith('group', GROUP, [TOPIC.id]);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'group.topics.set' }),
    );
    expect(events.updated).toHaveBeenCalledWith(expect.objectContaining({ change: 'topics' }));
  });
});

describe('transfer (§10)', () => {
  it('moves the column and grants the role', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service, rbac } = build(store);

    const row = await service.transfer(GROUP, MEMBER, ORGANIZER, false);

    expect(row.primaryOrganizerId).toBe(MEMBER);
    expect(rbac.grant).toHaveBeenCalledWith(
      { userId: MEMBER, role: 'group.primary_organizer', scopeId: GROUP },
      ORGANIZER,
    );
  });

  it('grants before it revokes, so the survivable failure is two organizers', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service, rbac } = build(store, {
      assignments: [{ id: 'old', userId: ORGANIZER, role: 'group.primary_organizer' }],
    });

    await service.transfer(GROUP, MEMBER, ORGANIZER, true);

    expect(rbac.grant.mock.invocationCallOrder[0]).toBeLessThan(
      rbac.revoke.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(rbac.revoke).toHaveBeenCalledWith('old', ORGANIZER, GROUP);
  });

  it('does not fail the transfer when the outgoing grant cannot be revoked', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service, rbac } = build(store, {
      assignments: [{ id: 'old', userId: ORGANIZER, role: 'group.primary_organizer' }],
    });
    rbac.revoke.mockRejectedValue(new Error('rbac unavailable'));

    expect((await service.transfer(GROUP, MEMBER, ORGANIZER, true)).primaryOrganizerId).toBe(
      MEMBER,
    );
  });

  it('is a no-op when the target already holds it', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ primaryOrganizerId: MEMBER }));
    const { service, rbac } = build(store);

    await service.transfer(GROUP, MEMBER, ORGANIZER, false);
    expect(rbac.grant).not.toHaveBeenCalled();
  });

  it('audits it, and says whether an administrator forced it', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service, audit } = build(store);

    await service.transfer(GROUP, MEMBER, ORGANIZER, true);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'group.transfer',
        after: expect.objectContaining({ primaryOrganizerId: MEMBER, byAdmin: true }),
      }),
      expect.anything(),
    );
  });
});

describe('configContext', () => {
  it('resolves the group’s country so a rule can differ by region', async () => {
    const { service } = build(new FakeGroupStore());
    expect(await service.configContext('l-city')).toEqual({ region: 'DE' });
  });

  it('answers the global scope for a group with no place', async () => {
    const { service } = build(new FakeGroupStore());
    expect(await service.configContext(null)).toEqual({});
  });

  it('answers the global scope rather than failing when geo is unwell', async () => {
    const { service, locations } = build(new FakeGroupStore());
    locations.ancestors.mockRejectedValue(new Error('geo unavailable'));
    expect(await service.configContext('l-city')).toEqual({});
  });
});
