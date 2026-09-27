/**
 * The services module's smaller seams: the settings service (the time-zone
 * precondition of JEIGER's own calendar, and a pause that keeps the calendar
 * a business already set up), the project-photo media owner (who may upload,
 * and who may see), and the public Leads API source (a keyset page through the
 * dashboard's own view).
 */

import { describe, expect, it } from 'vitest';

import { BusinessLeadsSource } from '../../../src/modules/services/public-api/business-leads.source.js';
import {
  SERVICE_PROJECT_OWNER_TYPE,
  ServiceProjectMediaOwnerContributor,
} from '../../../src/modules/services/service-project-media-owner.contributor.js';
import { ServiceSettingsService } from '../../../src/modules/services/settings/service-settings.service.js';
import { servicesHarness } from './support/services-harness.js';
import { uuid } from './support/services-fakes.js';

const JEIGER_CALENDAR = {
  acceptingLeads: true,
  nearbyJobs: true,
  appointments: { mode: 'jeiger', slotMinutes: 60, windows: { '1': [] } },
};

describe('ServiceSettingsService', () => {
  it('refuses malformed settings and a JEIGER calendar with no time zone', async () => {
    const h = servicesHarness();
    const service = new ServiceSettingsService(h.store as never, h.providers as never);
    await expect(service.put(uuid(), { acceptingLeads: 'yes' }, 'm')).rejects.toMatchObject({
      reason: 'invalid',
    });
    const zoneless = h.business({ businessId: uuid(), timezone: null });
    await expect(service.put(zoneless.businessId, JEIGER_CALENDAR, 'm')).rejects.toMatchObject({
      reason: 'no_timezone',
    });
    await expect(service.put(uuid(), JEIGER_CALENDAR, 'm')).rejects.toMatchObject({
      reason: 'no_timezone',
    });
  });

  it('keeps only the field its mode uses', async () => {
    const h = servicesHarness();
    const service = new ServiceSettingsService(h.store as never, h.providers as never);
    const business = h.business();
    const jeiger = await service.put(business.businessId, JEIGER_CALENDAR, 'm');
    expect(jeiger).toMatchObject({ appointmentMode: 'jeiger', slotMinutes: 60, bookingUrl: null });

    const elsewhere = await service.put(
      business.businessId,
      {
        acceptingLeads: true,
        nearbyJobs: false,
        appointments: { mode: 'booking_url', bookingUrl: 'https://book.example/me' },
      },
      'm',
    );
    expect(elsewhere).toMatchObject({
      appointmentMode: 'booking_url',
      bookingUrl: 'https://book.example/me',
      slotMinutes: null,
      updatedBy: 'm',
    });
    expect(await service.get(business.businessId)).toMatchObject({
      appointmentMode: 'booking_url',
    });
  });

  it('pauses leads and Nearby Jobs, keeping the calendar or defaulting it', async () => {
    const h = servicesHarness();
    const service = new ServiceSettingsService(h.store as never, h.providers as never);
    const business = h.business();
    await service.put(business.businessId, JEIGER_CALENDAR, 'm');
    const paused = await service.pause(business.businessId, 'm2');
    expect(paused).toMatchObject({
      acceptingLeads: false,
      nearbyJobs: false,
      appointmentMode: 'jeiger',
      slotMinutes: 60,
      updatedBy: 'm2',
    });
    const fresh = await service.pause(uuid(), 'm');
    expect(fresh).toMatchObject({
      appointmentMode: 'off',
      bookingUrl: null,
      slotMinutes: null,
      windows: {},
    });
  });
});

describe('ServiceProjectMediaOwnerContributor', () => {
  it('registers under its owner type', () => {
    const h = servicesHarness();
    const registered: unknown[] = [];
    const contributor = new ServiceProjectMediaOwnerContributor(
      { register: (c: unknown) => registered.push(c) } as never,
      h.store as never,
      h.targets,
    );
    contributor.onModuleInit();
    expect(registered).toEqual([contributor]);
    expect(contributor.ownerType).toBe(SERVICE_PROJECT_OWNER_TYPE);
  });

  it('lets the consumer manage photos of a draft or open project only', async () => {
    const h = servicesHarness();
    const contributor = new ServiceProjectMediaOwnerContributor(
      { register: () => undefined } as never,
      h.store as never,
      h.targets,
    );
    const me = { id: h.consumerId } as never;
    const draft = await h.draft();
    expect(await contributor.canManage(me, draft.id)).toBe(true);
    expect(await contributor.canManage({ id: uuid() } as never, draft.id)).toBe(false);
    expect(await contributor.canManage(me, uuid())).toBe(false);
    await h.projects.cancel(h.caller, draft.id);
    expect(await contributor.canManage(me, draft.id)).toBe(false);
  });

  it('shows photos to the consumer and to a team that holds a lead, nobody else', async () => {
    const h = servicesHarness();
    const contributor = new ServiceProjectMediaOwnerContributor(
      { register: () => undefined } as never,
      h.store as never,
      h.targets,
    );
    const business = h.business();
    const draft = await h.draft();
    await h.projects.send(h.caller, draft.id, { businessIds: [business.businessId] });
    const member = uuid();
    h.rbac.members.add(`${member}:${business.businessId}`);

    expect(await contributor.isVisible(null, draft.id)).toBe(false);
    expect(await contributor.isVisible({ id: h.consumerId } as never, draft.id)).toBe(true);
    expect(await contributor.isVisible({ id: member } as never, draft.id)).toBe(true);
    expect(await contributor.isVisible({ id: uuid() } as never, draft.id)).toBe(false);
    expect(await contributor.isVisible({ id: member } as never, uuid())).toBe(false);
  });
});

function withLeadPage(h: ReturnType<typeof servicesHarness>) {
  return Object.assign(h.store, {
    async leadsPageOfBusiness(
      businessId: string,
      query: { after: string | null; limit: number; id?: string },
    ) {
      return [...h.store.leads.values()]
        .filter((lead) => lead.businessId === businessId)
        .filter((lead) => query.id === undefined || lead.id === query.id)
        .toSorted((a, b) => (a.id < b.id ? -1 : 1))
        .filter((lead) => query.after === null || lead.id > query.after)
        .slice(0, query.limit);
    },
  });
}

describe('BusinessLeadsSource', () => {
  it('reads one lead, and null for a lead that is not this business’s', async () => {
    const h = servicesHarness();
    const store = withLeadPage(h);
    const business = h.business();
    const draft = await h.draft();
    await h.projects.send(h.caller, draft.id, { businessIds: [business.businessId] });
    const lead = [...h.store.leads.values()][0]!;
    const source = new BusinessLeadsSource(store as never);
    expect(await source.get(business.businessId, lead.id)).toMatchObject({
      id: lead.id,
      status: 'new',
      title: 'Paint two rooms',
    });
    expect(await source.get(uuid(), lead.id)).toBeNull();
  });

  it('pages with a cursor that is null on the last page, and drops a lead whose project is gone', async () => {
    const h = servicesHarness();
    const store = withLeadPage(h);
    const business = h.business();
    for (let i = 0; i < 3; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential fixtures
      const draft = await h.draft({ title: `Job ${i}` });
      // oxlint-disable-next-line no-await-in-loop
      await h.projects.send(h.caller, draft.id, { businessIds: [business.businessId] });
    }
    const source = new BusinessLeadsSource(store as never);
    const first = await source.list(business.businessId, { after: null, limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextAfter).toBe(first.items[1]?.id);
    const second = await source.list(business.businessId, { after: first.nextAfter, limit: 2 });
    expect(second.items).toHaveLength(1);
    expect(second.nextAfter).toBeNull();

    const lead = [...h.store.leads.values()][0]!;
    h.store.projects.delete(lead.projectId);
    expect(await source.get(business.businessId, lead.id)).toBeNull();
  });
});
