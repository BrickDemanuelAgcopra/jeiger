/**
 * Lead distribution and eligibility (P80 · `SVC-1`, `TAX-4`; ADR-088 §2) — the
 * task's acceptance: "lead distribution tests; eligibility deny".
 *
 * A consumer's send reaches exactly the businesses that may take the lead —
 * accepting requests, and `can('raq')` allowed on the owner's plan with the
 * listing's categories and country — each once, up to the cap, in their order;
 * every other business is refused with the reason. A category closed to Request
 * a Quote takes no project at all.
 */

import { describe, expect, it } from 'vitest';

import { ServicesRejectedError } from '../../../src/modules/services/services.errors.js';
import { CLOSED_CATEGORY, PAINTERS, servicesHarness } from './support/services-harness.js';
import { uuid } from './support/services-fakes.js';

async function rejection(work: Promise<unknown>): Promise<ServicesRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ServicesRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('sending a project', () => {
  it('delivers a lead to each eligible business, opens the project and routes every lead to its inbox', async () => {
    const h = servicesHarness();
    const [a, b] = [h.business(), h.business()];
    const project = await h.draft();

    const result = await h.projects.send(h.caller, project.id, {
      businessIds: [a.businessId, b.businessId],
    });

    expect(result.delivered).toEqual([a.businessId, b.businessId]);
    expect(result.refused).toEqual([]);
    expect(result.project.status).toBe('open');
    // 30 days after it opened: `services.lead_rules.projectOpenDays`.
    expect(Date.parse(result.project.expiresAt!) - Date.parse(result.project.openedAt!)).toBe(
      30 * 86_400_000,
    );
    expect(result.project.leadCount).toBe(2);

    // One `service_lead` thread per lead, the consumer on the customer side.
    expect(h.threads.opened.map((thread) => thread.businessId)).toEqual([
      a.businessId,
      b.businessId,
    ]);
    expect(h.threads.opened.every((thread) => thread.customerId === h.consumerId)).toBe(true);
    const leads = [...h.store.leads.values()];
    expect(leads.every((lead) => lead.conversationId !== null && lead.source === 'direct')).toBe(
      true,
    );
    // Each business's team told once; never a coordinate, never a price.
    const told = h.notifications.sent.filter((n) => n.templateKey === 'business.lead');
    expect(told).toHaveLength(2);
    expect(told[0]?.variables).toMatchObject({
      projectTitle: 'Paint two rooms',
      locationLabel: 'Islington',
    });
    expect(JSON.stringify(told)).not.toContain('51.534');
    expect(h.events.published.map((event) => event.name)).toContain('service_project.updated');
  });

  it('asks can(raq) on the owner’s business plan with the listing’s categories and country', async () => {
    const h = servicesHarness();
    const a = h.business({ businessId: uuid(), country: 'FR', categoryIds: [PAINTERS] });
    const project = await h.draft();
    await h.projects.send(h.caller, project.id, { businessIds: [a.businessId] });

    expect(h.resolver.asked).toEqual([
      {
        key: 'raq',
        context: {
          userId: a.ownerUserId,
          audience: 'business',
          roles: ['business_owner'],
          categoryIds: [PAINTERS],
          country: 'FR',
        },
      },
    ]);
  });

  it('refuses each business that may not take it, with the reason, and delivers to the rest', async () => {
    const h = servicesHarness();
    const eligible = h.business();
    const off = h.business();
    h.store.settings.get(off.businessId)!.acceptingLeads = false;
    const unpriced = h.business();
    h.resolver.denied.set(unpriced.ownerUserId!, { allowed: false, reason: 'plan' });
    const unclaimed = h.business({ businessId: uuid(), ownerUserId: null });
    const draftListing = h.business({ businessId: uuid(), published: false });
    const own = h.business();
    h.rbac.members.add(`${h.consumerId}:${own.businessId}`);
    const unknown = uuid();

    const project = await h.draft();
    const result = await h.projects.send(h.caller, project.id, {
      businessIds: [
        off.businessId,
        eligible.businessId,
        unpriced.businessId,
        unclaimed.businessId,
        draftListing.businessId,
        own.businessId,
        unknown,
      ],
    });

    expect(result.delivered).toEqual([eligible.businessId]);
    expect(result.refused).toEqual([
      { businessId: off.businessId, reason: 'not_accepting' },
      { businessId: unpriced.businessId, reason: 'not_eligible' },
      { businessId: unclaimed.businessId, reason: 'not_found' },
      { businessId: draftListing.businessId, reason: 'not_found' },
      { businessId: own.businessId, reason: 'own_business' },
      { businessId: unknown, reason: 'not_found' },
    ]);
    expect(h.threads.opened.map((thread) => thread.businessId)).toEqual([eligible.businessId]);
  });

  it('treats a can() that throws as not eligible — a yes is never the failure direction', async () => {
    const h = servicesHarness();
    const a = h.business();
    h.resolver.can = async () => {
      throw new Error('matrix unreachable');
    };
    const project = await h.draft();
    const error = await rejection(
      h.projects.send(h.caller, project.id, { businessIds: [a.businessId] }),
    );
    expect(error.reason).toBe('nothing_to_send');
    expect(error.details['refused']).toEqual([
      { businessId: a.businessId, reason: 'not_eligible' },
    ]);
    expect((await h.projects.get(h.consumerId, project.id)).status).toBe('draft');
  });

  it('stops at maxBusinessesPerProject and says so for the rest', async () => {
    const h = servicesHarness({
      config: {
        'services.lead_rules': {
          maxBusinessesPerProject: 2,
          nearbyRadiusKm: 40,
          maxNearbyLeadsPerProject: 5,
          projectOpenDays: 30,
          maxLiveProjectsPerUser: 10,
          maxSendsPerDay: 5,
        },
      },
    });
    const ids = [h.business(), h.business(), h.business()].map((fact) => fact.businessId);
    const project = await h.draft();
    const result = await h.projects.send(h.caller, project.id, { businessIds: ids });
    expect(result.delivered).toEqual(ids.slice(0, 2));
    expect(result.refused).toEqual([{ businessId: ids[2], reason: 'over_limit' }]);
  });

  it('resends to more businesses without delivering twice', async () => {
    const h = servicesHarness();
    const [a, b] = [h.business(), h.business()];
    const project = await h.draft();
    await h.projects.send(h.caller, project.id, { businessIds: [a.businessId] });
    const again = await h.projects.send(h.caller, project.id, {
      businessIds: [a.businessId, b.businessId],
    });

    expect(again.delivered).toEqual([b.businessId]);
    expect(again.refused).toEqual([{ businessId: a.businessId, reason: 'already_sent' }]);
    expect(h.store.leads.size).toBe(2);
    expect(
      h.events.published
        .filter((e) => e.name === 'service_project.updated')
        .map((e) => e.payload['change']),
    ).toEqual(['sent', 'resent']);
  });

  it('refuses a send with nobody to reach, and one where everybody refused', async () => {
    const h = servicesHarness();
    const project = await h.draft();
    expect(
      (await rejection(h.projects.send(h.caller, project.id, { businessIds: [] }))).reason,
    ).toBe('nothing_to_send');
    // Nearby Jobs alone is a send.
    const nearby = await h.projects.send(h.caller, project.id, {
      businessIds: [],
      nearbyOptIn: true,
    });
    expect(nearby.project.status).toBe('open');
    expect(nearby.project.nearbyOptIn).toBe(true);
  });

  it('holds a consumer to maxSendsPerDay and maxLiveProjectsPerUser', async () => {
    const rules = {
      maxBusinessesPerProject: 10,
      nearbyRadiusKm: 40,
      maxNearbyLeadsPerProject: 5,
      projectOpenDays: 30,
      maxLiveProjectsPerUser: 2,
      maxSendsPerDay: 1,
    };
    const h = servicesHarness({ config: { 'services.lead_rules': rules } });
    const a = h.business();
    const first = await h.draft();
    const second = await h.draft();
    await h.projects.send(h.caller, first.id, { businessIds: [a.businessId] });
    expect(
      (await rejection(h.projects.send(h.caller, second.id, { businessIds: [a.businessId] })))
        .reason,
    ).toBe('too_many_sends');
    expect((await rejection(h.draft())).reason).toBe('too_many_projects');
  });

  it('is refused whole while the services flag is off', async () => {
    const h = servicesHarness({ flagOn: false });
    expect((await rejection(h.draft())).reason).toBe('disabled');
  });
});

describe('category eligibility (TAX-4)', () => {
  it('refuses a project filed under a category closed to Request a Quote', async () => {
    const h = servicesHarness();
    const error = await rejection(h.draft({ categoryId: CLOSED_CATEGORY }));
    expect(error.reason).toBe('category_not_eligible');
    expect(error.details).toEqual({ field: 'categoryId' });
    expect(h.store.projects.size).toBe(0);
  });

  it('re-asks at the send, so a rule written after the draft stops it', async () => {
    const h = servicesHarness();
    const a = h.business();
    const project = await h.draft();
    h.modes.closed.add(PAINTERS);
    const error = await rejection(
      h.projects.send(h.caller, project.id, { businessIds: [a.businessId] }),
    );
    expect(error.reason).toBe('category_not_eligible');
    expect(h.store.leads.size).toBe(0);
  });

  it('refuses a category that is not a business category', async () => {
    const h = servicesHarness();
    const error = await rejection(h.draft({ categoryId: uuid() }));
    expect(error.reason).toBe('not_found');
  });
});

describe('the questionnaire', () => {
  it('checks the answers against the most specific questionnaire and freezes the questions on the project', async () => {
    const h = servicesHarness();
    h.store.putQuestionnaireRow(PAINTERS, [
      {
        key: 'rooms',
        type: 'number',
        label: 'How many rooms?',
        help: null,
        required: true,
        options: null,
        min: 1,
        max: 20,
        maxLength: null,
      },
    ]);
    const refused = await rejection(h.draft({ answers: { rooms: 40 } }));
    expect(refused.reason).toBe('invalid_answers');
    expect(refused.details['errors']).toEqual([
      { field: 'answers.rooms', code: 'out_of_range', message: 'At most 20.' },
    ]);

    const project = await h.draft({ answers: { rooms: 2 } });
    expect(project.answers).toEqual({ rooms: 2 });
    expect(project.questions.map((question) => question.key)).toEqual(['rooms']);
  });

  it('rounds the work’s point before storing it', async () => {
    const h = servicesHarness();
    const project = await h.draft();
    expect(project.coordinates).toEqual({ latitude: 51.534, longitude: -0.106 });
  });
});

describe('Nearby Jobs claims', () => {
  it('lets a nearby business take a lead up to the cap, once', async () => {
    const h = servicesHarness({
      config: {
        'services.lead_rules': {
          maxBusinessesPerProject: 10,
          nearbyRadiusKm: 40,
          maxNearbyLeadsPerProject: 1,
          projectOpenDays: 30,
          maxLiveProjectsPerUser: 10,
          maxSendsPerDay: 5,
        },
      },
    });
    const [first, second] = [h.business(), h.business()];
    for (const fact of [first, second]) h.store.settings.get(fact.businessId)!.nearbyJobs = true;
    const project = await h.draft();
    await h.projects.send(h.caller, project.id, { businessIds: [], nearbyOptIn: true });

    const lead = await h.leads.claim(first.businessId, project.id, 'member');
    expect(lead.source).toBe('nearby');
    // The team asked for it, so it is not told it arrived.
    expect(h.notifications.sent.filter((n) => n.templateKey === 'business.lead')).toHaveLength(0);
    expect((await rejection(h.leads.claim(first.businessId, project.id, 'member'))).reason).toBe(
      'already_holding',
    );
    expect((await rejection(h.leads.claim(second.businessId, project.id, 'member'))).reason).toBe(
      'nearby_full',
    );
  });

  it('refuses a claim outside the business’s categories as not nearby', async () => {
    const h = servicesHarness();
    const other = h.business({ businessId: uuid(), categoryIds: [uuid()] });
    h.store.settings.get(other.businessId)!.nearbyJobs = true;
    const project = await h.draft();
    await h.projects.send(h.caller, project.id, { businessIds: [], nearbyOptIn: true });
    expect((await rejection(h.leads.claim(other.businessId, project.id, 'member'))).reason).toBe(
      'not_nearby',
    );
  });
});

/** TASK-321 · one listing as the business module answers it: its id, address and distance. */
function near(businessId: string, distanceKm: number) {
  return { businessId, slug: `biz-${businessId.slice(-4)}`, distanceKm };
}

describe('matching businesses for a project (TASK-321)', () => {
  it('offers the businesses nearby that may take it, and none that already holds a lead', async () => {
    const h = servicesHarness();
    const [close, far, holding] = [h.business(), h.business(), h.business()];
    const off = h.business();
    h.store.settings.get(off.businessId)!.acceptingLeads = false;
    const unpriced = h.business();
    h.resolver.denied.set(unpriced.ownerUserId!, { allowed: false, reason: 'plan' });
    const own = h.business();
    h.rbac.members.add(`${h.consumerId}:${own.businessId}`);
    h.providers.nearby = [
      near(holding.businessId, 0.5),
      near(close.businessId, 1.24),
      near(off.businessId, 2),
      near(unpriced.businessId, 3),
      near(own.businessId, 4),
      near(far.businessId, 12.96),
    ];

    const project = await h.draft();
    await h.projects.send(h.caller, project.id, { businessIds: [holding.businessId] });
    const matches = await h.projects.matches(h.caller, project.id);

    // Nobody is measured yet, so the nearer comes first; distance is to one decimal.
    expect(matches.items).toEqual([
      {
        businessId: close.businessId,
        name: close.name,
        slug: `biz-${close.businessId.slice(-4)}`,
        distanceKm: 1.2,
        responseRate: null,
        medianResponseMinutes: null,
        sponsored: false,
      },
      expect.objectContaining({ businessId: far.businessId, distanceKm: 13 }),
    ]);
    // Ten may be sent to; one already was.
    expect(matches.remaining).toBe(9);
    // Asked of the business module with the project's own category path and the rules' radius.
    expect(h.providers.nearAsked.at(-1)).toMatchObject({
      categoryIds: expect.arrayContaining([PAINTERS]),
      radiusKm: 40,
    });
    // The work's point is the rounded one a business may be measured from, never the typed one.
    expect(h.providers.nearAsked.at(-1)?.point).toEqual({ latitude: 51.534, longitude: -0.106 });
  });

  it('offers no more than the project may still be sent to, and nothing once it is full', async () => {
    const rules = {
      maxBusinessesPerProject: 2,
      nearbyRadiusKm: 40,
      maxNearbyLeadsPerProject: 5,
      projectOpenDays: 30,
      maxLiveProjectsPerUser: 10,
      maxSendsPerDay: 5,
    };
    const h = servicesHarness({ config: { 'services.lead_rules': rules } });
    const all = [h.business(), h.business(), h.business(), h.business()];
    h.providers.nearby = all.map((fact, index) => near(fact.businessId, index + 1));
    const project = await h.draft();

    expect((await h.projects.matches(h.caller, project.id)).items).toHaveLength(2);
    await h.projects.send(h.caller, project.id, { businessIds: [all[0]!.businessId] });
    const one = await h.projects.matches(h.caller, project.id);
    expect(one.remaining).toBe(1);
    expect(one.items.map((item) => item.businessId)).toEqual([all[1]!.businessId]);
    await h.projects.send(h.caller, project.id, { businessIds: [all[1]!.businessId] });
    const asked = h.providers.nearAsked.length;
    expect(await h.projects.matches(h.caller, project.id)).toEqual({ items: [], remaining: 0 });
    // Full: the business module is not even asked.
    expect(h.providers.nearAsked).toHaveLength(asked);
  });

  it('is somebody else’s 404, and offers nothing for a project that is over', async () => {
    const h = servicesHarness();
    const business = h.business();
    h.providers.nearby = [near(business.businessId, 1)];
    const project = await h.draft();
    const stranger = { ...h.caller, userId: uuid() };
    expect((await rejection(h.projects.matches(stranger, project.id))).reason).toBe('not_found');

    await h.projects.cancel(h.caller, project.id);
    expect(await h.projects.matches(h.caller, project.id)).toEqual({ items: [], remaining: 0 });
  });
});

describe('a sponsored place among the matches (TASK-322)', () => {
  const CAMPAIGN = '99999999-9999-4999-8999-999999999999';

  it('draws a promoted match first and labelled, and never promotes a business that is not a match', async () => {
    const h = servicesHarness();
    const [nearest, promoted] = [h.business(), h.business()];
    const stranger = uuid();
    h.providers.nearby = [near(nearest.businessId, 1), near(promoted.businessId, 9)];
    h.sponsoredAds.promoting.set(promoted.businessId, {
      campaignId: CAMPAIGN,
      costMillis: 1_500_000,
      valid: true,
    });
    // A campaign for a business nobody would have suggested is not asked about at all.
    h.sponsoredAds.promoting.set(stranger, { campaignId: CAMPAIGN, costMillis: 1, valid: true });

    const project = await h.draft();
    const matches = await h.projects.matches(h.caller, project.id);
    expect(matches.items.map((item) => [item.businessId, item.sponsored])).toEqual([
      [promoted.businessId, true],
      [nearest.businessId, false],
    ]);
    expect(h.sponsoredAds.served.at(-1)).toEqual({
      placement: 'quote_flow',
      onlySubjectIds: [nearest.businessId, promoted.businessId],
    });
    // Being shown costs nothing.
    expect(h.sponsoredAds.clicks).toEqual([]);
  });

  it('charges the click when the request is delivered to the promoted business, and only then', async () => {
    const h = servicesHarness();
    const [organic, promoted] = [h.business(), h.business()];
    h.providers.nearby = [near(organic.businessId, 1), near(promoted.businessId, 2)];
    h.sponsoredAds.promoting.set(promoted.businessId, {
      campaignId: CAMPAIGN,
      costMillis: 1_500_000,
      valid: true,
    });
    const project = await h.draft();
    await h.projects.matches(h.caller, project.id);

    // Sent to the organic match alone: the promoted business was shown and not chosen.
    await h.projects.send(h.caller, project.id, { businessIds: [organic.businessId] });
    expect(h.sponsoredAds.clicks).toEqual([]);
    expect(h.store.sponsoredLeads).toEqual([]);

    // Sent to the promoted one: one click by the consumer, one sponsored lead at its price.
    await h.projects.send(h.caller, project.id, { businessIds: [promoted.businessId] });
    expect(h.sponsoredAds.clicks).toEqual([
      expect.objectContaining({
        impressionId: `imp-${promoted.businessId}`,
        userId: h.consumerId,
      }),
    ]);
    const lead = [...h.store.leads.values()].find((row) => row.businessId === promoted.businessId);
    expect(h.store.sponsoredLeads).toEqual([
      {
        leadId: lead?.id,
        campaignId: CAMPAIGN,
        impressionId: `imp-${promoted.businessId}`,
        costMillis: 1_500_000,
      },
    ]);
  });

  it('charges nothing for a request that was refused, an invalid click or a unit past its window', async () => {
    const h = servicesHarness();
    const [refused, invalid, late] = [h.business(), h.business(), h.business()];
    h.providers.nearby = [refused, invalid, late].map((fact, index) =>
      near(fact.businessId, index + 1),
    );
    for (const fact of [refused, invalid, late]) {
      h.sponsoredAds.promoting.set(fact.businessId, {
        campaignId: CAMPAIGN,
        costMillis: 900_000,
        valid: fact !== invalid,
      });
    }
    const project = await h.draft();
    await h.projects.matches(h.caller, project.id);
    // Between being offered and the send: one stops taking leads, one unit expires.
    h.store.settings.get(refused.businessId)!.acceptingLeads = false;
    h.sponsoredAds.expired.add(`imp-${late.businessId}`);

    const result = await h.projects.send(h.caller, project.id, {
      businessIds: [refused.businessId, invalid.businessId, late.businessId],
    });
    expect(result.delivered).toEqual([invalid.businessId, late.businessId]);
    // Both leads were delivered; neither is a sponsored lead, and the refused one was never clicked.
    expect(h.store.sponsoredLeads).toEqual([]);
    expect(h.sponsoredAds.clicks.map((click) => click.impressionId)).toEqual([
      `imp-${invalid.businessId}`,
    ]);
  });

  it('delivers the leads even when the ads module fails', async () => {
    const h = servicesHarness();
    const business = h.business();
    h.providers.nearby = [near(business.businessId, 1)];
    h.sponsoredAds.promoting.set(business.businessId, {
      campaignId: CAMPAIGN,
      costMillis: 1,
      valid: true,
    });
    const project = await h.draft();
    await h.projects.matches(h.caller, project.id);
    h.sponsoredAds.record = async () => {
      throw new Error('redis is down');
    };
    const result = await h.projects.send(h.caller, project.id, {
      businessIds: [business.businessId],
    });
    expect(result.delivered).toEqual([business.businessId]);
    expect(h.store.sponsoredLeads).toEqual([]);
  });
});
