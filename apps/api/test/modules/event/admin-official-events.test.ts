/**
 * `/admin/community/events` — the staff console for official community events
 * (P88c · `SOC-4`; ADR-114).
 *
 * The rules themselves are pinned in `event-lifecycle.test.ts` over the real
 * `EventService`. What is pinned here is the door:
 *
 * 1. **a non-Community-Manager is refused** — every mutation names
 *    `permission.community.manage`, and the shipped RBAC catalogue grants that
 *    to nobody outside the community team and the Super Admin, so the refusal
 *    is a property of the catalogue rather than of a role name in a test;
 * 2. **the console always acts as staff, on the official kind**, whatever the
 *    body says;
 * 3. **the body cannot carry what an official event may not be** — the
 *    whitelisting pipe answers a 400 before the service is reached;
 * 4. **`GET rules` reads the switches**, and says free, venue-less, standalone.
 */

import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminOfficialEventRulesSchema,
  INTERNAL_ROLE_KEYS,
  permissionsForRoles,
} from '@jeiger/contracts';

import { ADMIN_ONLY_KEY, PERMISSIONS_KEY } from '../../../src/modules/config/rbac/roles.guard.js';
import { AdminOfficialEventsController } from '../../../src/modules/event/admin-official-events.controller.js';
import {
  CreateOfficialEventDto,
  UpdateOfficialEventDto,
} from '../../../src/modules/event/dto/official-event.dto.js';
import { eventRow } from './support/event-fakes.js';

const MANAGE = 'permission.community.manage';
const MUTATIONS = [
  'create',
  'update',
  'publish',
  'cancel',
  'archive',
  'restore',
  'remove',
] as const;

function build(off: readonly string[] = []) {
  const row = eventRow({ type: 'community' });
  const events = {
    create: vi.fn(async () => row),
    update: vi.fn(async () => row),
    publish: vi.fn(async () => row),
    cancel: vi.fn(async () => row),
    archive: vi.fn(async () => row),
    restore: vi.fn(async () => row),
    delete: vi.fn(async () => undefined),
    themesOf: vi.fn(async () => []),
    topicIdsOf: vi.fn(async () => []),
    hostsOf: vi.fn(async () => []),
  };
  const flags = { allowsFeature: vi.fn(async (key: string) => !off.includes(key)) };
  const config = {
    get: vi.fn(async (key: string) => (key.endsWith('_length') ? 200 : 5)),
  };
  const controller = new AdminOfficialEventsController(
    events as never,
    flags as never,
    config as never,
  );
  return { controller, events, flags };
}

const principal = { id: 'staff-1', roles: ['community_manager'] } as never;
const request = { user: principal } as never;

describe('the door (P88c)', () => {
  it('is admin-only, and every mutation asks permission.community.manage', () => {
    expect(Reflect.getMetadata(ADMIN_ONLY_KEY, AdminOfficialEventsController)).toBe(true);
    for (const handler of MUTATIONS) {
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, AdminOfficialEventsController.prototype[handler]),
        handler,
      ).toEqual([MANAGE]);
    }
    // The read half, so the Read-only Auditor can see what the console offers.
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, AdminOfficialEventsController.prototype.rules),
    ).toEqual(['permission.community.read']);
  });

  it('is refused to every internal role but the community team and the Super Admin', () => {
    const holders = INTERNAL_ROLE_KEYS.filter((role) =>
      permissionsForRoles([role]).includes(MANAGE),
    );
    expect(holders.toSorted()).toEqual(['community_manager', 'super_admin']);
    // Named explicitly because §38's reading of Trust & Safety is disputed (q91).
    expect(permissionsForRoles(['readonly_auditor'])).not.toContain(MANAGE);
    expect(permissionsForRoles(['readonly_auditor'])).toContain('permission.community.read');
  });
});

describe('the console acts as staff, on the official kind', () => {
  it('creates a community event whatever else the body holds', async () => {
    const { controller, events } = build();
    await controller.create(principal, request, { title: 'City clean-up' });
    expect(events.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'staff-1', staff: true }),
      { title: 'City clean-up', type: 'community' },
    );
  });

  it('edits and publishes as staff, so no plan and no quota is asked', async () => {
    const { controller, events } = build();
    const params = { eventId: 'e1' };
    await controller.update(principal, request, params, { title: 'Again' });
    await controller.publish(principal, request, params, { announce: true });
    expect(events.update).toHaveBeenCalledWith(expect.objectContaining({ staff: true }), 'e1', {
      title: 'Again',
    });
    expect(events.publish).toHaveBeenCalledWith(
      expect.objectContaining({ staff: true }),
      'e1',
      true,
    );
  });
});

/** What the global `ValidationPipe`'s options refuse in this body, by property. */
async function errorsOf(cls: new () => object, body: Record<string, unknown>) {
  const errors = await validate(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property).toSorted();
}

describe('the body cannot carry what an official event may not be', () => {
  it('refuses a kind, a price, a group, a venue or a draft on create', async () => {
    expect(
      await errorsOf(CreateOfficialEventDto, {
        title: 'Clean-up',
        type: 'standard',
        isPaid: true,
        groupId: 'a1a1a1a1-0000-4000-8000-000000000001',
        venueBusinessId: 'a1a1a1a1-0000-4000-8000-000000000002',
        draftId: 'a1a1a1a1-0000-4000-8000-000000000003',
      }),
    ).toEqual(['draftId', 'groupId', 'isPaid', 'type', 'venueBusinessId']);
    expect(await errorsOf(CreateOfficialEventDto, { title: 'Clean-up', format: 'online' })).toEqual(
      [],
    );
  });

  it('refuses a price or a venue on an edit', async () => {
    expect(
      await errorsOf(UpdateOfficialEventDto, {
        isPaid: true,
        venueBusinessId: 'a1a1a1a1-0000-4000-8000-000000000002',
      }),
    ).toEqual(['isPaid', 'venueBusinessId']);
  });
});

describe('GET rules', () => {
  it('reads the switches, and says free, venue-less and standalone', async () => {
    const { controller } = build(['event.online']);
    const rules = AdminOfficialEventRulesSchema.parse(await controller.rules());
    expect(rules).toMatchObject({
      flagOn: true,
      formats: ['in_person', 'hybrid'],
      paid: false,
      venueBooking: false,
      standalone: true,
      permission: MANAGE,
    });
  });

  it('says so when community_events is off', async () => {
    const { controller } = build(['event.create.community', 'event.online', 'event.hybrid']);
    expect(await controller.rules()).toMatchObject({ flagOn: false, formats: ['in_person'] });
  });
});
