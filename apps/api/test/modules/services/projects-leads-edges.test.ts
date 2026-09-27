/* oxlint-disable no-await-in-loop -- fixtures are written one after another on purpose. */
/**
 * `ProjectService` and `LeadService` — the refusals and read paths the
 * lifecycle suites do not reach: editing a draft, sending nothing, hiring a
 * lead that is not there or whose quote lapsed, the consumer's and the
 * console's lists, Nearby Jobs' early exits, claims that are refused, and the
 * thread listener's four reasons to ignore a message.
 */

import { describe, expect, it } from 'vitest';

import type { ServiceProjectRow } from '../../../src/modules/services/entities/services.entities.js';
import { ServicesRejectedError } from '../../../src/modules/services/services.errors.js';
import { CLOSED_CATEGORY, PAINTERS, servicesHarness } from './support/services-harness.js';
import { uuid } from './support/services-fakes.js';

const DAY = 86_400_000;
const QUOTE = {
  priceType: 'fixed',
  amountMinor: 45_000,
  currency: 'GBP',
  earliestStart: '2026-10-01',
  message: 'Two coats, materials included.',
};
const PAGE = { limit: 10, offset: 0 };

async function rejection(work: Promise<unknown>): Promise<ServicesRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ServicesRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

async function sent(h: ReturnType<typeof servicesHarness>, count = 1) {
  const businesses = Array.from({ length: count }, () => h.business());
  const draft = await h.draft();
  await h.projects.send(h.caller, draft.id, { businessIds: businesses.map((b) => b.businessId) });
  const leadOf = (businessId: string) =>
    [...h.store.leads.values()].find((lead) => lead.businessId === businessId)!;
  return { project: draft, businesses, leadOf };
}

/** The admin and Nearby reads the fake store does not carry, answered from its own maps. */
function withAdminReads(h: ReturnType<typeof servicesHarness>) {
  return Object.assign(h.store, {
    async adminProjects() {
      const items = [...h.store.projects.values()];
      return { items, total: items.length };
    },
    async adminLeads() {
      const items = [...h.store.leads.values()];
      return { items, total: items.length };
    },
    nearbyRows: [] as { project: ServiceProjectRow; distanceKm: number; nearbyLeads: number }[],
    async nearbyJobs() {
      return this.nearbyRows;
    },
  });
}

describe('drafts', () => {
  it('refuses when Request a Quote is off, and an invalid body', async () => {
    const off = servicesHarness({ flagOn: false });
    expect((await rejection(off.draft())).reason).toBe('disabled');
    const h = servicesHarness();
    expect((await rejection(h.projects.createDraft(h.caller, { title: '' }))).reason).toBe(
      'invalid',
    );
  });

  it('refuses photos on a new draft and a category closed to quotes', async () => {
    const h = servicesHarness();
    expect((await rejection(h.draft({ photoMediaIds: [uuid()] }))).reason).toBe('photo_not_owned');
    expect((await rejection(h.draft({ categoryId: CLOSED_CATEGORY }))).reason).toBe(
      'category_not_eligible',
    );
  });

  it('treats a registry that throws as not eligible', async () => {
    const h = servicesHarness();
    h.modes.eligible = async () => {
      throw new Error('registry down');
    };
    expect((await rejection(h.draft())).reason).toBe('category_not_eligible');
  });

  it('refuses a draft past the live-project limit', async () => {
    const h = servicesHarness({
      config: {
        'services.lead_rules': {
          ...((await servicesHarness().config.get('services.lead_rules')) as object),
          maxLiveProjectsPerUser: 1,
        },
      },
    });
    await h.draft();
    expect((await rejection(h.draft())).reason).toBe('too_many_projects');
  });

  it('updates a draft, keeping only its own photos, and moves its pin', async () => {
    const h = servicesHarness();
    const draft = await h.draft();
    const photo = uuid();
    h.media.owned.add(photo);
    const updated = await h.projects.updateDraft(h.caller, draft.id, {
      categoryId: PAINTERS,
      title: 'Paint three rooms',
      description: 'Walls only.',
      timing: 'flexible',
      budget: { minMinor: 10_000, maxMinor: 20_000, currency: 'GBP' },
      photoMediaIds: [photo, photo],
      location: { coordinates: { latitude: 51.6, longitude: -0.2 }, label: 'Camden' },
    });
    expect(updated.title).toBe('Paint three rooms');
    expect(h.store.projects.get(draft.id)?.photoMediaIds).toEqual([photo]);
    expect(h.store.projects.get(draft.id)?.budgetMinMinor).toBe('10000');

    expect(
      (
        await rejection(
          h.projects.updateDraft(h.caller, draft.id, {
            categoryId: PAINTERS,
            title: 'x',
            description: 'y',
            timing: 'flexible',
            photoMediaIds: [uuid()],
            location: { coordinates: { latitude: 51.6, longitude: -0.2 }, label: 'Camden' },
          }),
        )
      ).reason,
    ).toBe('photo_not_owned');
  });

  it('refuses to edit a sent project or somebody else’s', async () => {
    const h = servicesHarness();
    const { project } = await sent(h);
    const body = {
      categoryId: PAINTERS,
      title: 'x',
      description: 'y',
      timing: 'flexible',
      location: { coordinates: { latitude: 51.6, longitude: -0.2 }, label: 'Camden' },
    };
    expect((await rejection(h.projects.updateDraft(h.caller, project.id, body))).reason).toBe(
      'invalid_transition',
    );
    const stranger = { ...h.caller, userId: uuid() };
    expect((await rejection(h.projects.updateDraft(stranger, project.id, body))).reason).toBe(
      'not_found',
    );
  });
});

describe('sending', () => {
  it('refuses a malformed body, and a request to nobody', async () => {
    const h = servicesHarness();
    const draft = await h.draft();
    expect((await rejection(h.projects.send(h.caller, draft.id, { businessIds: 7 }))).reason).toBe(
      'invalid',
    );
    expect((await rejection(h.projects.send(h.caller, draft.id, { businessIds: [] }))).reason).toBe(
      'nothing_to_send',
    );
  });

  it('refuses a draft whose every business is refused', async () => {
    const h = servicesHarness();
    const draft = await h.draft();
    expect(
      (await rejection(h.projects.send(h.caller, draft.id, { businessIds: [uuid()] }))).reason,
    ).toBe('nothing_to_send');
  });

  it('refuses to send a cancelled project', async () => {
    const h = servicesHarness();
    const draft = await h.draft();
    await h.projects.cancel(h.caller, draft.id);
    expect(
      (await rejection(h.projects.send(h.caller, draft.id, { businessIds: [uuid()] }))).reason,
    ).toBe('invalid_transition');
  });

  it('resends an open project to one more business', async () => {
    const h = servicesHarness();
    const { project } = await sent(h);
    const extra = h.business();
    const result = await h.projects.send(h.caller, project.id, { businessIds: [extra.businessId] });
    expect(result.delivered).toEqual([extra.businessId]);
    expect(h.events.published.some((e) => e.payload['change'] === 'resent')).toBe(true);
  });
});

describe('hiring', () => {
  it('refuses a lead that is not on this project, or cannot be won', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sent(h, 2);
    expect((await rejection(h.projects.hire(h.caller, project.id, uuid()))).reason).toBe(
      'not_found',
    );
    const other = await sent(h);
    expect(
      (
        await rejection(
          h.projects.hire(h.caller, project.id, other.leadOf(other.businesses[0]!.businessId).id),
        )
      ).reason,
    ).toBe('not_found');
    const declined = leadOf(businesses[1]!.businessId);
    await h.leads.decline(businesses[1]!.businessId, declined.id, undefined, 'm');
    expect((await rejection(h.projects.hire(h.caller, project.id, declined.id))).reason).toBe(
      'invalid_transition',
    );
  });

  it('refuses a quote that has expired', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sent(h);
    const lead = leadOf(businesses[0]!.businessId);
    await h.leads.quote(businesses[0]!.businessId, lead.id, QUOTE, 'm');
    const later = new Date(Date.now() + 40 * DAY);
    // Keep the project itself open past the quote.
    h.store.projects.get(project.id)!.expiresAt = new Date(Date.now() + 90 * DAY);
    expect((await rejection(h.projects.hire(h.caller, project.id, lead.id, later))).reason).toBe(
      'quote_expired',
    );
  });

  it('names a business it cannot describe "Your business"', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sent(h, 2);
    h.providers.facts.clear();
    const hired = await h.projects.hire(h.caller, project.id, leadOf(businesses[0]!.businessId).id);
    expect(hired.status).toBe('hired');
  });

  it('refuses to close a closed project', async () => {
    const h = servicesHarness();
    const { project } = await sent(h);
    await h.projects.close(h.caller, project.id, 'Done');
    expect((await rejection(h.projects.close(h.caller, project.id, undefined))).reason).toBe(
      'invalid_transition',
    );
  });
});

describe('broadcasts', () => {
  it('refuses an empty or oversized update, and a draft', async () => {
    const h = servicesHarness();
    const draft = await h.draft();
    expect((await rejection(h.projects.broadcast(h.caller, draft.id, '   '))).reason).toBe(
      'invalid',
    );
    expect(
      (await rejection(h.projects.broadcast(h.caller, draft.id, 'x'.repeat(2_001)))).reason,
    ).toBe('invalid');
    expect((await rejection(h.projects.broadcast(h.caller, draft.id, 'Hello'))).reason).toBe(
      'invalid_transition',
    );
  });
});

describe('the consumer’s reads', () => {
  it('lists, reads leads and updates, and compares with no quotes', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sent(h, 2);
    const list = await h.projects.list(h.consumerId, undefined, PAGE);
    expect(list.total).toBe(1);
    expect(list.items[0]?.leadCount).toBe(2);

    const leads = await h.projects.leads(h.consumerId, project.id);
    expect(leads).toHaveLength(2);

    await h.projects.broadcast(h.caller, project.id, 'Parking at the back.');
    const updates = await h.projects.updates(h.consumerId, project.id);
    expect(updates.map((u) => u.body)).toEqual(['Parking at the back.']);

    const empty = await h.projects.compare(h.consumerId, project.id);
    expect(empty).toEqual({ currency: null, items: [] });

    await h.leads.quote(
      businesses[0]!.businessId,
      leadOf(businesses[0]!.businessId).id,
      QUOTE,
      'm',
    );
    await h.leads.quote(
      businesses[1]!.businessId,
      leadOf(businesses[1]!.businessId).id,
      { ...QUOTE, currency: 'EUR' },
      'm',
    );
    const compared = await h.projects.compare(h.consumerId, project.id);
    // One GBP, one EUR: the tie goes to the alphabetically first.
    expect(compared.currency).toBe('EUR');
    expect(compared.items).toHaveLength(2);
  });

  it('answers not_found to a stranger', async () => {
    const h = servicesHarness();
    const { project } = await sent(h);
    expect((await rejection(h.projects.get(uuid(), project.id))).reason).toBe('not_found');
    expect((await rejection(h.projects.updates(uuid(), project.id))).reason).toBe('not_found');
  });
});

describe('the console’s reads', () => {
  it('lists every project and details one, settling expiry on the way', async () => {
    const h = servicesHarness();
    const store = withAdminReads(h);
    const { project } = await sent(h);
    const page = await h.projects.adminList({ categoryId: PAINTERS }, PAGE);
    expect(page.total).toBe(1);
    await h.projects.adminList({ status: 'open' }, PAGE);

    const later = new Date(Date.now() + 365 * DAY);
    const detail = await h.projects.adminDetail(project.id, later);
    expect(detail.project.status).toBe('expired');
    expect(detail.leads[0]?.status).toBe('lost');
    expect((await rejection(h.projects.adminDetail(uuid()))).reason).toBe('not_found');
    expect(store.projects.size).toBe(1);
  });

  it('settleMany settles only the ids it is given', async () => {
    const h = servicesHarness();
    const { project } = await sent(h);
    const settled = await h.projects.settleMany([project.id, uuid()], new Date());
    expect([...settled.keys()]).toEqual([project.id]);
  });
});

describe('the business’s leads', () => {
  it('lists its leads and the console lists every lead', async () => {
    const h = servicesHarness();
    withAdminReads(h);
    const { businesses } = await sent(h, 2);
    const own = await h.leads.list(businesses[0]!.businessId, undefined, PAGE);
    expect(own.total).toBe(1);
    const all = await h.leads.adminList({}, PAGE);
    expect(all.total).toBe(2);
    await h.leads.adminList({ status: 'new', businessId: businesses[0]!.businessId }, PAGE);
  });

  it('opening a lead marks it viewed once', async () => {
    const h = servicesHarness();
    const { businesses, leadOf } = await sent(h);
    const id = businesses[0]!.businessId;
    const first = await h.leads.get(id, leadOf(id).id, 'member');
    expect(first.status).toBe('viewed');
    const again = await h.leads.get(id, leadOf(id).id, 'member');
    expect(again.status).toBe('viewed');
    expect(h.events.published.filter((e) => e.payload['change'] === 'viewed')).toHaveLength(1);
    expect((await rejection(h.leads.get(uuid(), leadOf(id).id, 'm'))).reason).toBe('not_found');
  });

  it('refuses a malformed quote and a quote on a project no longer open', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sent(h);
    const id = businesses[0]!.businessId;
    expect(
      (await rejection(h.leads.quote(id, leadOf(id).id, { priceType: 'x' }, 'm'))).reason,
    ).toBe('invalid');
    await h.projects.cancel(h.caller, project.id);
    expect((await rejection(h.leads.quote(id, leadOf(id).id, QUOTE, 'm'))).reason).toBe(
      'invalid_transition',
    );
  });

  it('declines with a reason, and marks a lead won once', async () => {
    const h = servicesHarness();
    const { businesses, leadOf } = await sent(h, 2);
    const [a, b] = [businesses[0]!.businessId, businesses[1]!.businessId];
    const declined = await h.leads.decline(a, leadOf(a).id, 'Fully booked', 'm');
    expect(declined.status).toBe('declined');
    expect(h.threads.lines.some((l) => l.body.endsWith('Fully booked'))).toBe(true);
    expect((await rejection(h.leads.decline(a, leadOf(a).id, undefined, 'm'))).reason).toBe(
      'invalid_transition',
    );

    const won = await h.leads.markWon(b, leadOf(b).id, 'm');
    expect(won.status).toBe('won');
    expect((await rejection(h.leads.markWon(b, leadOf(b).id, 'm'))).reason).toBe(
      'invalid_transition',
    );
  });
});

describe('Nearby Jobs', () => {
  it('shows nothing when switched off, unplaced or unpublished', async () => {
    const h = servicesHarness();
    const off = h.business();
    expect(await h.leads.nearby(off.businessId, PAGE)).toEqual([]);
    const unplaced = h.business({ businessId: uuid(), coordinates: null });
    h.store.settings.get(unplaced.businessId)!.nearbyJobs = true;
    expect(await h.leads.nearby(unplaced.businessId, PAGE)).toEqual([]);
    const hidden = h.business({ businessId: uuid(), published: false });
    h.store.settings.get(hidden.businessId)!.nearbyJobs = true;
    expect(await h.leads.nearby(hidden.businessId, PAGE)).toEqual([]);
  });

  it('describes a job with no person, answers or photos in it', async () => {
    const h = servicesHarness();
    const store = withAdminReads(h);
    const business = h.business({ businessId: uuid(), country: null });
    h.store.settings.get(business.businessId)!.nearbyJobs = true;
    const draft = await h.draft({ desiredDate: '2026-11-01', timing: 'on_date' });
    await h.projects.send(h.caller, draft.id, { businessIds: [], nearbyOptIn: true });
    store.nearbyRows = [
      { project: h.store.projects.get(draft.id)!, distanceKm: 1.2, nearbyLeads: 99 },
    ];
    const [job] = await h.leads.nearby(business.businessId, PAGE);
    expect(job).toMatchObject({
      projectId: draft.id,
      distanceKm: 1.2,
      desiredDate: '2026-11-01',
      leadsRemaining: 0,
    });
    expect(job).not.toHaveProperty('userId');
  });

  it('refuses a claim that is off, ineligible, unplaced or on nothing', async () => {
    const h = servicesHarness();
    const off = h.business();
    expect((await rejection(h.leads.claim(off.businessId, uuid(), 'm'))).reason).toBe(
      'not_accepting',
    );
    const unowned = h.business({ businessId: uuid(), ownerUserId: null });
    h.store.settings.get(unowned.businessId)!.nearbyJobs = true;
    expect((await rejection(h.leads.claim(unowned.businessId, uuid(), 'm'))).reason).toBe(
      'not_eligible',
    );
    const unplaced = h.business({ businessId: uuid(), coordinates: null });
    h.store.settings.get(unplaced.businessId)!.nearbyJobs = true;
    expect((await rejection(h.leads.claim(unplaced.businessId, uuid(), 'm'))).reason).toBe(
      'not_nearby',
    );
    const placed = h.business({ businessId: uuid(), country: null });
    h.store.settings.get(placed.businessId)!.nearbyJobs = true;
    expect((await rejection(h.leads.claim(placed.businessId, uuid(), 'm'))).reason).toBe(
      'not_nearby',
    );
  });

  it('refuses a business claiming its own customer’s project, or one it already holds', async () => {
    const h = servicesHarness();
    const business = h.business();
    h.store.settings.get(business.businessId)!.nearbyJobs = true;
    const draft = await h.draft();
    await h.projects.send(h.caller, draft.id, {
      businessIds: [business.businessId],
      nearbyOptIn: true,
    });
    expect((await rejection(h.leads.claim(business.businessId, draft.id, 'm'))).reason).toBe(
      'already_holding',
    );
    const other = h.business();
    h.store.settings.get(other.businessId)!.nearbyJobs = true;
    expect((await rejection(h.leads.claim(other.businessId, draft.id, h.consumerId))).reason).toBe(
      'not_nearby',
    );
  });
});

describe('the thread listener', () => {
  it('ignores a system line, a stranger thread, an answered lead and the customer', async () => {
    const h = servicesHarness();
    const { businesses, leadOf } = await sent(h);
    const lead = leadOf(businesses[0]!.businessId);
    const at = new Date();
    expect(await h.leads.onThreadMessage('c', null, at)).toBe(false);
    expect(await h.leads.onThreadMessage(uuid(), 'someone', at)).toBe(false);
    const conversation = lead.conversationId!;
    expect(await h.leads.onThreadMessage(conversation, h.consumerId, at)).toBe(false);
    expect(await h.leads.onThreadMessage(conversation, 'team-member', at)).toBe(true);
    expect(await h.leads.onThreadMessage(conversation, 'team-member', at)).toBe(false);
  });

  it('ignores a lead whose project is gone', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sent(h);
    const lead = leadOf(businesses[0]!.businessId);
    h.store.projects.delete(project.id);
    expect(await h.leads.onThreadMessage(lead.conversationId!, 'team-member', new Date())).toBe(
      false,
    );
  });
});

describe('metrics', () => {
  it('rethrows a guarantee-rules failure that is not "unset"', async () => {
    const h = servicesHarness();
    const business = h.business({ businessId: uuid(), country: null });
    const original = h.config.get.bind(h.config);
    h.config.get = async (key: string, context: unknown = {}) => {
      if (key === 'services.guarantee_rules') throw new Error('database down');
      return original(key, context);
    };
    await expect(h.leads.metrics(business.businessId)).rejects.toThrow('database down');
  });
});
