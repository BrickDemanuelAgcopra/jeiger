/* oxlint-disable no-await-in-loop -- fixtures are written one after another on purpose. */
/**
 * The project lifecycle and the response metrics (P80 · `SVC-1`; feature map
 * §21 rows 3–4; ADR-088 §3–4) — the task's acceptance: "metrics tests".
 *
 * Quote → hire → close; cancel; expiry settled on touch; broadcasts. Response
 * time is measured from the first answer however it came — a quote, a decline,
 * or a message in the lead's thread — and recorded once; the metrics and the
 * Guaranteed standing are recomputed from the rows on every read.
 */

import { describe, expect, it } from 'vitest';
import { serviceProjectPath } from '@jeiger/contracts';

import { ServicesRejectedError } from '../../../src/modules/services/services.errors.js';
import { servicesHarness } from './support/services-harness.js';

const DAY = 86_400_000;
const QUOTE = {
  priceType: 'fixed',
  amountMinor: 45_000,
  currency: 'GBP',
  earliestStart: '2026-10-01',
  message: 'Two coats, materials included.',
};

async function rejection(work: Promise<unknown>): Promise<ServicesRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ServicesRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

async function sentProject(h: ReturnType<typeof servicesHarness>, count = 2) {
  const businesses = Array.from({ length: count }, () => h.business());
  const draft = await h.draft({ budget: { minMinor: 30_000, maxMinor: 60_000, currency: 'GBP' } });
  await h.projects.send(h.caller, draft.id, { businessIds: businesses.map((b) => b.businessId) });
  const leads = [...h.store.leads.values()];
  const leadOf = (businessId: string) => leads.find((lead) => lead.businessId === businessId)!;
  return { project: draft, businesses, leadOf };
}

describe('a quote', () => {
  it('marks the lead quoted, records the first response once and tells the consumer', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sentProject(h, 1);
    const business = businesses[0]!;
    const lead = leadOf(business.businessId);

    const quoted = await h.leads.quote(business.businessId, lead.id, QUOTE, 'member');
    expect(quoted.status).toBe('quoted');
    expect(quoted.respondedVia).toBe('quote');
    expect(quoted.quote).toMatchObject({
      priceType: 'fixed',
      amountMinor: 45_000,
      revision: 1,
      expired: false,
    });
    // Valid for `quote.expiry_days` from the moment it was written.
    expect(Math.abs(Date.parse(quoted.quote!.validUntil) - Date.now() - 30 * DAY)).toBeLessThan(
      60_000,
    );
    const firstAt = quoted.firstResponseAt;

    const revised = await h.leads.quote(
      business.businessId,
      lead.id,
      { ...QUOTE, amountMinor: 42_000 },
      'member',
    );
    expect(revised.quote).toMatchObject({ amountMinor: 42_000, revision: 2 });
    expect(revised.firstResponseAt).toBe(firstAt);

    const received = h.notifications.sent.filter(
      (n) => n.templateKey === 'business.quote_received',
    );
    expect(received.map((n) => n.recipients)).toEqual([
      [{ userId: h.consumerId }],
      [{ userId: h.consumerId }],
    ]);
    // No price in any notice.
    expect(JSON.stringify(received)).not.toContain('45000');
    // TASK-094c: the link is the consumer's project page, `serviceProjectPath`.
    expect(received[0]?.variables['projectUrl']).toMatch(
      new RegExp(`${serviceProjectPath(project.id)}$`, 'u'),
    );
    expect(project.id).toBeDefined();
  });

  it('is refused from another business, and once the lead is declined', async () => {
    const h = servicesHarness();
    const { businesses, leadOf } = await sentProject(h, 2);
    const [a, b] = businesses as [(typeof businesses)[0], (typeof businesses)[0]];
    expect(
      (await rejection(h.leads.quote(b.businessId, leadOf(a.businessId).id, QUOTE, 'm'))).reason,
    ).toBe('not_found');
    await h.leads.decline(a.businessId, leadOf(a.businessId).id, 'Fully booked', 'm');
    expect(
      (await rejection(h.leads.quote(a.businessId, leadOf(a.businessId).id, QUOTE, 'm'))).reason,
    ).toBe('invalid_transition');
  });
});

describe('the lifecycle', () => {
  it('hires one business: its lead won, the others lost, each told which', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sentProject(h, 3);
    const [a, b, c] = businesses as [
      (typeof businesses)[0],
      (typeof businesses)[0],
      (typeof businesses)[0],
    ];
    await h.leads.quote(a.businessId, leadOf(a.businessId).id, QUOTE, 'm');
    await h.leads.decline(c.businessId, leadOf(c.businessId).id, undefined, 'm');

    const hired = await h.projects.hire(h.caller, project.id, leadOf(a.businessId).id);
    expect(hired.status).toBe('hired');
    expect(hired.hiredLeadId).toBe(leadOf(a.businessId).id);
    expect(h.store.leads.get(leadOf(a.businessId).id)!.status).toBe('won');
    expect(h.store.leads.get(leadOf(b.businessId).id)!.status).toBe('lost');
    // A declined lead stays declined.
    expect(h.store.leads.get(leadOf(c.businessId).id)!.status).toBe('declined');

    const replies = h.notifications.sent.filter((n) => n.templateKey === 'business.quote_reply');
    expect(replies.map((n) => n.variables['hired'])).toEqual([true, false]);

    // Two decisions end as one success and one refusal.
    expect(
      (await rejection(h.projects.hire(h.caller, project.id, leadOf(b.businessId).id))).reason,
    ).toBe('invalid_transition');

    const closed = await h.projects.close(h.caller, project.id, 'All done, thank you');
    expect(closed.status).toBe('closed');
    expect(closed.closedAt).not.toBeNull();
  });

  it('refuses to hire on an expired quote', async () => {
    const h = servicesHarness({ config: { 'quote.expiry_days': 1 } });
    const { project, businesses, leadOf } = await sentProject(h, 1);
    const lead = leadOf(businesses[0]!.businessId);
    await h.leads.quote(
      businesses[0]!.businessId,
      lead.id,
      QUOTE,
      'm',
      new Date(Date.now() - 2 * DAY),
    );
    expect((await rejection(h.projects.hire(h.caller, project.id, lead.id))).reason).toBe(
      'quote_expired',
    );
  });

  it('cancels: every open lead cancelled, each business told', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sentProject(h, 2);
    const cancelled = await h.projects.cancel(h.caller, project.id);
    expect(cancelled.status).toBe('cancelled');
    for (const business of businesses) {
      expect(h.store.leads.get(leadOf(business.businessId).id)!.status).toBe('cancelled');
    }
    expect(
      h.notifications.sent.filter((n) => n.templateKey === 'business.lead_update'),
    ).toHaveLength(2);
    expect(
      h.threads.lines.filter((line) => line.body === 'The customer cancelled this request.'),
    ).toHaveLength(2);
  });

  it('settles an expired project on the next touch: expired, its open leads lost', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sentProject(h, 1);
    const row = h.store.projects.get(project.id)!;
    h.store.projects.set(project.id, { ...row, expiresAt: new Date(Date.now() - 1000) });

    const read = await h.projects.get(h.consumerId, project.id);
    expect(read.status).toBe('expired');
    expect(h.store.leads.get(leadOf(businesses[0]!.businessId).id)!.status).toBe('lost');
    expect(
      h.events.published.some(
        (e) => e.name === 'service_project.updated' && e.payload['change'] === 'expired',
      ),
    ).toBe(true);
    expect(
      (await rejection(h.projects.hire(h.caller, project.id, leadOf(businesses[0]!.businessId).id)))
        .reason,
    ).toBe('invalid_transition');
  });

  it('broadcasts an update to every business still on the project, and keeps it', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sentProject(h, 2);
    await h.leads.decline(
      businesses[1]!.businessId,
      leadOf(businesses[1]!.businessId).id,
      undefined,
      'm',
    );
    await h.projects.broadcast(h.caller, project.id, 'The ceiling is 3 m high.');
    const told = h.notifications.sent.filter((n) => n.templateKey === 'business.lead_update');
    expect(told).toHaveLength(1);
    expect(told[0]!.variables['update']).toBe('The ceiling is 3 m high.');
    expect(await h.projects.updates(h.consumerId, project.id)).toMatchObject([
      { body: 'The ceiling is 3 m high.' },
    ]);
  });

  it('compares quotes: cheapest first with its badge', async () => {
    const h = servicesHarness();
    const { project, businesses, leadOf } = await sentProject(h, 3);
    const [a, b] = businesses as [(typeof businesses)[0], (typeof businesses)[0]];
    await h.leads.quote(
      a.businessId,
      leadOf(a.businessId).id,
      { ...QUOTE, amountMinor: 50_000 },
      'm',
    );
    await h.leads.quote(
      b.businessId,
      leadOf(b.businessId).id,
      { ...QUOTE, amountMinor: 40_000, earliestStart: '2026-11-01' },
      'm',
    );
    const comparison = await h.projects.compare(h.consumerId, project.id);
    expect(comparison.currency).toBe('GBP');
    expect(comparison.items.map((item) => [item.lead.businessId, item.rank, item.badges])).toEqual([
      [b.businessId, 1, ['lowest_price', 'fastest_response']],
      [a.businessId, 2, ['earliest_start', 'fastest_response']],
    ]);
  });

  it('keeps another consumer out of the project entirely', async () => {
    const h = servicesHarness();
    const { project } = await sentProject(h, 1);
    expect((await rejection(h.projects.get('someone-else', project.id))).reason).toBe('not_found');
  });
});

describe('response metrics', () => {
  it('records a first response from a business message in the lead’s thread, once, and never the customer’s', async () => {
    const h = servicesHarness();
    const { businesses, leadOf } = await sentProject(h, 1);
    const lead = h.store.leads.get(leadOf(businesses[0]!.businessId).id)!;
    const envelope = (senderId: string | null, at: string) =>
      ({
        name: 'message.sent',
        occurredAt: at,
        actor: { type: 'user' },
        subject: { type: 'conversation', id: lead.conversationId },
        payload: { conversationId: lead.conversationId, kind: 'user_business', senderId },
      }) as never;

    expect(await h.listener.handle(envelope(h.consumerId, new Date().toISOString()))).toBe(
      'ignored',
    );
    expect(await h.listener.handle(envelope(null, new Date().toISOString()))).toBe('ignored');
    const answeredAt = new Date(lead.deliveredAt.getTime() + 25 * 60_000);
    expect(await h.listener.handle(envelope('team-member', answeredAt.toISOString()))).toBe(
      'recorded',
    );
    // A redelivery changes nothing.
    expect(await h.listener.handle(envelope('team-member', new Date().toISOString()))).toBe(
      'ignored',
    );
    expect(h.store.leads.get(lead.id)).toMatchObject({
      firstResponseAt: answeredAt,
      respondedVia: 'message',
    });
  });

  it('computes response time and rate from the leads, and the Guaranteed standing from its rules', async () => {
    const h = servicesHarness({
      config: {
        'services.guarantee_rules': {
          minCountedLeads: 3,
          minResponseRate: 0.6,
          maxMedianResponseMinutes: 60,
        },
      },
    });
    const business = h.business();
    const now = new Date();
    const at = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3_600_000);
    const rows = [
      { delivered: at(72), answeredAfter: 20 },
      { delivered: at(50), answeredAfter: 40 },
      { delivered: at(30), answeredAfter: null }, // ignored past the 24 h grace
      { delivered: at(2), answeredAfter: null }, // fresh: not counted yet
      { delivered: at(24 * 120), answeredAfter: 5 }, // outside the 90-day window
    ];
    for (const row of rows) {
      const project = await h.draft();
      const lead = await h.store.insertLead({
        projectId: project.id,
        businessId: business.businessId,
        source: 'direct',
        deliveredAt: row.delivered,
      });
      if (row.answeredAfter !== null) {
        await h.store.markFirstResponse(
          lead!.id,
          new Date(row.delivered.getTime() + row.answeredAfter * 60_000),
          'quote',
        );
      }
      h.store.projects.get(project.id)!.status = 'closed';
    }

    const metrics = await h.leads.metrics(business.businessId, now);
    expect(metrics).toEqual({
      businessId: business.businessId,
      windowDays: 90,
      leads: 4,
      counted: 3,
      responded: 2,
      responseRate: 2 / 3,
      medianResponseMinutes: 30,
      enoughData: true,
      qualityScore: null,
      guarantee: { status: 'qualified', unmet: [] },
    });
  });

  it('reports the program unconfigured until its rules are written, and names what a business misses', async () => {
    const unconfigured = servicesHarness();
    const business = unconfigured.business();
    expect((await unconfigured.leads.metrics(business.businessId)).guarantee).toEqual({
      status: 'unconfigured',
      unmet: [],
    });

    const strict = servicesHarness({
      config: {
        'services.guarantee_rules': {
          minCountedLeads: 5,
          minResponseRate: 0.9,
          maxMedianResponseMinutes: 10,
        },
      },
    });
    const other = strict.business();
    const metrics = await strict.leads.metrics(other.businessId);
    expect(metrics.enoughData).toBe(false);
    expect(metrics.guarantee).toEqual({
      status: 'not_qualified',
      unmet: ['too_few_leads', 'response_rate', 'response_time'],
    });
  });
});
