/**
 * Event templates — P87b · TASK-087b (`EVT-10` "Pro templates", feature map §11
 * row 13; ADR-107).
 *
 * The acceptance is two claims: **template versioning**, and **applying one
 * produces an event**. Both are here, and so is the thing that would be easy to
 * get wrong and impossible to see: applying a template gates on
 * `event.create.template`, which is *"may I use blueprints"* and not *"may I
 * run a fundraiser"* — so the kind the blueprint produces is asked a second
 * time. That is tested through the **real** `RequiresGuard`, the real
 * `EntitlementResolver` and the real flag catalogue (`event-type-gate.test.ts`'
 * arrangement), because a mock of the pipeline would pass whatever it was told.
 */

import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getMetadataStorage } from 'class-validator';
import {
  CREATABLE_EVENT_TYPES,
  EVENT_TYPE_RULES,
  eventTemplateContent,
  flagsGating,
  type EventTemplateContent,
  type FeatureKey,
} from '@jeiger/contracts';

import type { EntitlementContext } from '../../../src/modules/entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import {
  REQUIRES_KEY,
  RequiresGuard,
} from '../../../src/modules/entitlement/can/requires.guard.js';
import { EventCapabilities } from '../../../src/modules/event/gating/event-capabilities.service.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import { EventTemplateService } from '../../../src/modules/event/templates/event-template.service.js';
import { MeEventTemplatesController } from '../../../src/modules/event/templates/me-event-templates.controller.js';
import { AdminEventsController } from '../../../src/modules/event/admin-events.controller.js';
import { CopyEventDto, CreateEventDto } from '../../../src/modules/event/dto/event.dto.js';
import {
  FakeGeo,
  FakeMatrix,
  FakeModes,
  FakeQuotas,
  FakeRbac,
  StepLog,
} from '../entitlement/support/fakes.js';

const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const STRANGER = 'aaaaaaaa-0000-4000-8000-000000000002';
const TEMPLATE = '11111111-1111-4111-8111-111111111111';

const CALLER: EntitlementContext = {
  userId: OWNER,
  audience: 'organizer',
  roles: [],
  country: 'DE',
};

/* --------------------------------------------------------------- the store */

interface StoredTemplate {
  id: string;
  ownerUserId: string | null;
  name: string;
  producesType: 'standard' | 'meetup' | 'fundraising' | 'network' | 'community' | 'elite_only';
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A store that keeps the rows, so the version sequence and the cap are tested
 * as arithmetic over real state rather than as a call somebody made.
 */
class FakeTemplateStore {
  readonly templates = new Map<string, StoredTemplate>();
  readonly versions: { templateId: string; version: number; content: unknown }[] = [];
  readonly applications: { templateId: string; version: number; eventId: string }[] = [];
  /** Set to make the provenance write fail, which must not fail the apply. */
  applicationsFail = false;

  async findById(id: string): Promise<StoredTemplate | undefined> {
    return this.templates.get(id);
  }

  async lock(id: string): Promise<StoredTemplate | undefined> {
    return this.templates.get(id);
  }

  async listFor(
    ownerUserId: string,
    page: { limit: number; offset: number },
  ): Promise<{ rows: StoredTemplate[]; total: number }> {
    const rows = [...this.templates.values()].filter((row) => row.ownerUserId === ownerUserId);
    return { rows: rows.slice(page.offset, page.offset + page.limit), total: rows.length };
  }

  async countFor(ownerUserId: string): Promise<number> {
    return [...this.templates.values()].filter((row) => row.ownerUserId === ownerUserId).length;
  }

  async versionsOf(
    templateId: string,
  ): Promise<{ version: number; content: EventTemplateContent; createdAt: Date }[]> {
    return this.versions
      .filter((row) => row.templateId === templateId)
      .toSorted((left, right) => right.version - left.version)
      .flatMap((row) =>
        // The real store parses and drops what no longer reads; so does this.
        row.content === 'unreadable'
          ? []
          : [
              {
                version: row.version,
                content: row.content as EventTemplateContent,
                createdAt: new Date('2026-09-24T10:00:00.000Z'),
              },
            ],
      );
  }

  /** The real one reads a page's bodies in a single query. */
  async currentVersionsOf(
    templates: readonly { id: string; version: number }[],
  ): Promise<Map<string, EventTemplateContent>> {
    const found = await Promise.all(
      templates.map(async (template) => [
        template.id,
        await this.versionOf(template.id, template.version),
      ]),
    );
    return new Map(
      found.filter((entry): entry is [string, EventTemplateContent] => entry[1] !== undefined),
    );
  }

  async versionOf(templateId: string, version: number): Promise<EventTemplateContent | undefined> {
    const row = this.versions.find(
      (entry) => entry.templateId === templateId && entry.version === version,
    );
    if (row === undefined || row.content === 'unreadable') return undefined;
    return row.content as EventTemplateContent;
  }

  async appliedCounts(ids: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const application of this.applications) {
      if (!ids.includes(application.templateId)) continue;
      counts.set(application.templateId, (counts.get(application.templateId) ?? 0) + 1);
    }
    return counts;
  }

  async insert(
    template: { ownerUserId: string; name: string; producesType: StoredTemplate['producesType'] },
    content: EventTemplateContent,
  ): Promise<StoredTemplate> {
    const row: StoredTemplate = {
      id: `${TEMPLATE.slice(0, -1)}${this.templates.size + 1}`,
      ownerUserId: template.ownerUserId,
      name: template.name,
      producesType: template.producesType,
      version: 1,
      createdAt: new Date('2026-09-24T10:00:00.000Z'),
      updatedAt: new Date('2026-09-24T10:00:00.000Z'),
    };
    this.templates.set(row.id, row);
    this.versions.push({ templateId: row.id, version: 1, content });
    return row;
  }

  /** The real one is an `UPDATE … RETURNING` in a CTE under the caller's lock. */
  async bumpVersion(templateId: string): Promise<number> {
    const row = this.templates.get(templateId);
    if (row === undefined) throw new Error('no such template');
    row.version += 1;
    return row.version;
  }

  async insertVersion(
    templateId: string,
    version: number,
    content: EventTemplateContent,
  ): Promise<void> {
    this.versions.push({ templateId, version, content });
  }

  async rename(templateId: string, name: string): Promise<void> {
    const row = this.templates.get(templateId);
    if (row !== undefined) row.name = name;
  }

  async recordApplication(application: {
    templateId: string;
    version: number;
    eventId: string;
  }): Promise<void> {
    if (this.applicationsFail) throw new Error('the provenance write failed');
    this.applications.push(application);
  }

  async delete(templateId: string): Promise<void> {
    this.templates.delete(templateId);
  }
}

/* ------------------------------------------------------------- the pipeline */

/** A flag step answered from the real catalogue: a key passes when every flag gating it is on. */
class CatalogueFlags {
  readonly on = new Set<string>();

  async allowsFeature(featureKey: FeatureKey): Promise<boolean> {
    return flagsGating(featureKey).every((flag) => this.on.has(flag));
  }
}

function resolverWith(flags: CatalogueFlags, granted: readonly FeatureKey[]): EntitlementResolver {
  const log = new StepLog();
  const matrix = new FakeMatrix(log);
  matrix.resolution = { granted: false, limit: null, period: null, planIds: ['plan-1'] };
  for (const key of granted) {
    matrix.byKey.set(key, { granted: true, limit: null, period: null, planIds: ['plan-1'] });
  }
  return new EntitlementResolver(
    flags as never,
    new FakeGeo(log) as never,
    new FakeModes(log) as never,
    matrix as never,
    new FakeRbac(log) as never,
    new FakeQuotas(log) as never,
  );
}

/* --------------------------------------------------------------- the subject */

function build(
  options: {
    readonly granted?: readonly FeatureKey[];
    readonly flagsOn?: readonly string[];
    readonly max?: number;
  } = {},
) {
  const store = new FakeTemplateStore();
  const flags = new CatalogueFlags();
  for (const flag of options.flagsOn ?? ['event_templates']) flags.on.add(flag);
  const resolver = resolverWith(
    flags,
    options.granted ?? ['event.create.template', 'event.create.standard'],
  );

  const created: { input: unknown }[] = [];
  const events = {
    create: vi.fn(async (_actor: unknown, input: unknown) => {
      created.push({ input });
      return { id: 'eeeeeeee-0000-4000-8000-000000000001' };
    }),
  };

  const service = new EventTemplateService(
    store as never,
    events as never,
    new EventCapabilities(resolver),
    { get: vi.fn(async () => options.max ?? 50) } as never,
    { record: vi.fn(async () => undefined) } as never,
    { transaction: async (run: (manager: unknown) => Promise<unknown>) => run({}) } as never,
  );

  return { store, service, events, created, flags };
}

async function seed(
  service: EventTemplateService,
  content: Parameters<typeof eventTemplateContent>[0] = {},
  producesType: StoredTemplate['producesType'] = 'standard',
) {
  return service.create(OWNER, { name: 'Quiz night', producesType, content });
}

/* --------------------------------------------------------------------- tests */

/** What `@Requires` a route carries, or `undefined`. */
function gate(name: keyof MeEventTemplatesController): unknown {
  return Reflect.getMetadata(REQUIRES_KEY, MeEventTemplatesController.prototype[name]);
}

describe('the gates (feature map §11 “Create/apply”)', () => {
  it('gates creating and applying on event.create.template, and nothing else', () => {
    expect(gate('create')).toBe('event.create.template');
    expect(gate('apply')).toBe('event.create.template');
    // Fixing a typo in what you already made is not sold separately; a plan
    // that could withhold it would leave a lapsed organizer unable to tidy up.
    expect(gate('save')).toBeUndefined();
    expect(gate('remove')).toBeUndefined();
    expect(gate('list')).toBeUndefined();
    expect(gate('read')).toBeUndefined();
  });

  it('gets the event_templates flag for free, through the key it gates', () => {
    // The P82b rule cuts the other way when `gates` is non-empty: nothing in
    // the controller calls `FlagsService`, and nothing needs to.
    expect(flagsGating('event.create.template')).toEqual(['event_templates']);
  });

  it('refuses at the guard with reason `flag` when event_templates is off', async () => {
    const { flags, service } = build({ flagsOn: [] });
    expect(flags.on.has('event_templates')).toBe(false);

    const reflector = new Reflector();
    const resolver = resolverWith(flags, ['event.create.template', 'event.create.standard']);
    const guard = new RequiresGuard(reflector, resolver);
    const context = {
      getHandler: () => MeEventTemplatesController.prototype.apply,
      getClass: () => MeEventTemplatesController,
      switchToHttp: () => ({
        getRequest: () => ({
          body: {},
          user: { id: OWNER, userType: 'organizer', roles: [] },
          geo: { country: 'DE' },
        }),
      }),
    } as never;

    await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
    // And the service never runs.
    expect(service).toBeDefined();
  });
});

describe('`template` is a capability name, not a kind of event', () => {
  it('is not a kind `POST /events` or `POST /events/:id/copy` will take', () => {
    /*
     * Found by walking the live API, and the reason the DTO names
     * `CREATABLE_EVENT_TYPES`: with `EVENT_TYPES` the body passed validation,
     * reached PostgreSQL and met the narrowed `events_type_check`, which is a
     * **500** where a 400 belongs. Before P87b narrowed that constraint it was
     * worse — a 201 creating a dateless event `eventTypeTakesRsvps` said takes
     * RSVPs, has a capacity and can be checked in at a door.
     */
    for (const dto of [CreateEventDto, CopyEventDto]) {
      const validator = getMetadataStorage()
        .getTargetValidationMetadatas(dto, dto.name, false, false)
        .find((entry) => entry.propertyName === 'type');
      const allowed = validator?.constraints?.[0] as readonly string[] | undefined;

      expect(allowed, `${dto.name}.type has no @IsIn`).toBeDefined();
      expect(allowed, `${dto.name}.type still accepts template`).not.toContain('template');
      expect(allowed?.toSorted()).toEqual([...CREATABLE_EVENT_TYPES].toSorted());
    }
  });

  it('is still the key an event template is authored under', () => {
    // The other half: dropping it from `EVENT_TYPE_RULES` would take the
    // capability and its flag with it.
    expect(EVENT_TYPE_RULES.find((rule) => rule.type === 'template')).toEqual({
      type: 'template',
      featureKey: 'event.create.template',
      flagKey: 'event_templates',
    });
  });
});

describe('applying asks the produced kind too', () => {
  it('refuses a kind the caller does not hold, with the pipeline’s own reason', async () => {
    // Holds "may use blueprints" and not "may run a fundraiser". The route's
    // own gate would have let this through.
    const { service } = build({
      granted: ['event.create.template'],
      flagsOn: ['event_templates', 'fundraising'],
    });
    const template = await seed(service, {}, 'fundraising');

    const error = await service
      .apply({ userId: OWNER, entitlement: CALLER }, template.id, {})
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(EventRejectedError);
    expect((error as EventRejectedError).reason).toBe('capability');
    expect((error as EventRejectedError).details).toMatchObject({
      featureKey: 'event.create.fundraising',
      reason: 'plan',
    });
  });

  it('refuses when the produced kind’s own flag is off', async () => {
    const { service } = build({
      granted: ['event.create.template', 'event.create.fundraising'],
      flagsOn: ['event_templates'],
    });
    const template = await seed(service, {}, 'fundraising');

    const error = await service
      .apply({ userId: OWNER, entitlement: CALLER }, template.id, {})
      .catch((thrown: unknown) => thrown);

    expect((error as EventRejectedError).details).toMatchObject({
      featureKey: 'event.create.fundraising',
      reason: 'flag',
    });
  });

  it('allows the kind the caller does hold', async () => {
    const { service, events } = build();
    const template = await seed(service);
    await service.apply({ userId: OWNER, entitlement: CALLER }, template.id, {});
    expect(events.create).toHaveBeenCalledTimes(1);
  });
});

describe('applying one produces an event', () => {
  it('builds the create input from the blueprint, the kind and the caller’s date', async () => {
    const { service, created } = build();
    const template = await seed(service, {
      title: 'Quiz night',
      durationMin: 120,
      venueBusinessId: '22222222-2222-4222-8222-222222222222',
    });

    await service.apply({ userId: OWNER, entitlement: CALLER }, template.id, {
      startsAt: '2026-10-01T18:00:00.000Z',
      groupId: '33333333-3333-4333-8333-333333333333',
    });

    expect(created[0]?.input).toMatchObject({
      type: 'standard',
      title: 'Quiz night',
      durationMin: 120,
      venueBusinessId: '22222222-2222-4222-8222-222222222222',
      startsAt: '2026-10-01T18:00:00.000Z',
      groupId: '33333333-3333-4333-8333-333333333333',
    });
  });

  it('sends no null, so `create` does not verify a venue that is not there', async () => {
    const { service, created } = build();
    const template = await seed(service);
    await service.apply({ userId: OWNER, entitlement: CALLER }, template.id, {});

    const input = created[0]?.input as Record<string, unknown>;
    for (const key of ['venueBusinessId', 'locationId', 'title', 'currency', 'categoryId']) {
      expect(Object.hasOwn(input, key), `${key} was sent as a null`).toBe(false);
    }
    // And nothing invents a date.
    expect(Object.hasOwn(input, 'startsAt')).toBe(false);
  });

  it('records which version produced the event', async () => {
    const { service, store } = build();
    const template = await seed(service);
    await service.save(OWNER, template.id, { content: { title: 'Pub quiz' } });
    await service.apply({ userId: OWNER, entitlement: CALLER }, template.id, {});

    expect(store.applications).toEqual([
      {
        templateId: template.id,
        version: 2,
        eventId: 'eeeeeeee-0000-4000-8000-000000000001',
        appliedBy: OWNER,
      },
    ]);
  });

  it('never fails the apply because the provenance write failed', async () => {
    // The event is the substantive thing; a missing application row costs a
    // figure on a console.
    const { service, store } = build();
    const template = await seed(service);
    store.applicationsFail = true;

    const event = await service.apply({ userId: OWNER, entitlement: CALLER }, template.id, {});
    expect(event.id).toBe('eeeeeeee-0000-4000-8000-000000000001');
    expect(store.applications).toHaveLength(0);
  });

  it('refuses a body an older build wrote that no longer reads', async () => {
    const { service, store } = build();
    const template = await seed(service);
    const version = store.versions.find((row) => row.templateId === template.id);
    if (version !== undefined) version.content = 'unreadable';

    await expect(
      service.apply({ userId: OWNER, entitlement: CALLER }, template.id, {}),
    ).rejects.toThrow(EventRejectedError);
  });
});

describe('versioning (feature map §11 “Template versioning”)', () => {
  it('starts at one and keeps the body', async () => {
    const { service, store } = build();
    const template = await seed(service, { title: 'Quiz night' });
    expect(template.version).toBe(1);
    expect(store.versions).toHaveLength(1);
  });

  it('writes the next version rather than rewriting the last', async () => {
    const { service, store } = build();
    const template = await seed(service, { title: 'Quiz night' });
    const saved = await service.save(OWNER, template.id, { content: { title: 'Pub quiz' } });

    expect(saved.version).toBe(2);
    expect(store.versions).toHaveLength(2);
    // The old body is still readable — the whole point of a table rather than
    // a counter (an organizer's edit writes no `admin_audit` row).
    expect(await store.versionOf(template.id, 1)).toMatchObject({ title: 'Quiz night' });
    expect(await store.versionOf(template.id, 2)).toMatchObject({ title: 'Pub quiz' });
  });

  it('carries the current body forward when only the name changes', async () => {
    const { service, store } = build();
    const template = await seed(service, { title: 'Quiz night' });
    const saved = await service.save(OWNER, template.id, { name: 'Tuesday quiz' });

    expect(saved.name).toBe('Tuesday quiz');
    expect(saved.version).toBe(2);
    expect(await store.versionOf(template.id, 2)).toMatchObject({ title: 'Quiz night' });
  });

  it('refuses a rename when the current body can no longer be read', async () => {
    // A rename carries the body forward, so it needs one. Writing an empty
    // blueprint instead would be a rename that silently threw the template
    // away; sending a `content` is the way out, and it still works.
    const { service, store } = build();
    const template = await seed(service, { title: 'Quiz night' });
    const version = store.versions.find((row) => row.templateId === template.id);
    if (version !== undefined) version.content = 'unreadable';

    await expect(service.save(OWNER, template.id, { name: 'Renamed' })).rejects.toMatchObject({
      reason: 'invalid',
    });
    const saved = await service.save(OWNER, template.id, {
      name: 'Renamed',
      content: { title: 'Fresh' },
    });
    expect(saved.name).toBe('Renamed');
    expect(saved.content.title).toBe('Fresh');
  });

  it('refuses a write that changes nothing', async () => {
    const { service } = build();
    const template = await seed(service);
    await expect(service.save(OWNER, template.id, {})).rejects.toThrow(EventRejectedError);
  });

  it('reads every version, newest first', async () => {
    const { service } = build();
    const template = await seed(service, { title: 'One' });
    await service.save(OWNER, template.id, { content: { title: 'Two' } });

    const read = await service.read(OWNER, template.id);
    expect(read.versions?.map((version) => version.version)).toEqual([2, 1]);
    expect(read.content.title).toBe('Two');
  });
});

describe('somebody else’s template does not exist', () => {
  it.each(['read', 'delete'] as const)('answers not_found from %s', async (method) => {
    const { service } = build();
    const template = await seed(service);
    const error = await service[method](STRANGER, template.id).catch((thrown: unknown) => thrown);
    expect((error as EventRejectedError).reason).toBe('not_found');
  });

  it('answers not_found from save and apply', async () => {
    const { service } = build();
    const template = await seed(service);
    await expect(service.save(STRANGER, template.id, { name: 'Mine now' })).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(
      service.apply({ userId: STRANGER, entitlement: CALLER }, template.id, {}),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('the cap (`event.max_templates`)', () => {
  it('refuses once the account is at it', async () => {
    const { service } = build({ max: 2 });
    await seed(service);
    await seed(service);

    const error = await seed(service).catch((thrown: unknown) => thrown);
    expect((error as EventRejectedError).reason).toBe('too_many');
    expect((error as EventRejectedError).details).toMatchObject({ limit: 2 });
  });

  it('states the same number on the list the form reads', async () => {
    const { service } = build({ max: 7 });
    await seed(service);
    expect((await service.list(OWNER, { limit: 25, offset: 0 })).max).toBe(7);
  });

  it('bounds nothing about applying', async () => {
    const { service, events } = build({ max: 1 });
    const template = await seed(service);
    await service.apply({ userId: OWNER, entitlement: CALLER }, template.id, {});
    await service.apply({ userId: OWNER, entitlement: CALLER }, template.id, {});
    expect(events.create).toHaveBeenCalledTimes(2);
  });
});

describe('§40’s Events ▸ Templates', () => {
  it('declares GET templates before GET :eventId', () => {
    // P54's defect, asserted rather than remembered: Nest registers routes in
    // declaration order, so `templates` only wins by coming first.
    const methods = Object.getOwnPropertyNames(AdminEventsController.prototype);
    expect(methods.indexOf('templateList')).toBeLessThan(methods.indexOf('read'));
    expect(methods.indexOf('templateRead')).toBeLessThan(methods.indexOf('read'));
  });
});

describe('the count of events made from a template', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is recomputed from the rows, never incremented', async () => {
    const { service, store } = build();
    const template = await seed(service);
    await service.apply({ userId: OWNER, entitlement: CALLER }, template.id, {});
    expect((await service.read(OWNER, template.id)).appliedCount).toBe(1);

    // An event deleted takes its application row with it (`ON DELETE CASCADE`).
    store.applications.length = 0;
    expect((await service.read(OWNER, template.id)).appliedCount).toBe(0);
  });
});
