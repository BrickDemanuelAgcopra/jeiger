/**
 * Credit for an invalid sponsored lead (TASK-323 · `SVC-2`, PRD §12 q1516).
 *
 * A business charged for a lead that could never have been work asks for the
 * click back inside a window, once; an administrator decides; an approval is an
 * ad credit, never cash, granted with the decision or not at all.
 */

import { describe, expect, it } from 'vitest';

import { ServicesRejectedError } from '../../../src/modules/services/services.errors.js';
import { servicesHarness } from './support/services-harness.js';
import { uuid } from './support/services-fakes.js';

const CAMPAIGN = '99999999-9999-4999-8999-999999999999';
const ADMIN = '88888888-8888-4888-8888-888888888888';
const DAY = 86_400_000;

async function rejection(work: Promise<unknown>): Promise<ServicesRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ServicesRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

/** A sponsored lead delivered `NOW`, charged `costMillis`, with a 15-day window unless told otherwise. */
async function sponsoredLead(
  options: { costMillis?: number; rules?: { windowDays: number } | null; sponsored?: boolean } = {},
) {
  const rules = options.rules === undefined ? { windowDays: 15 } : options.rules;
  const h = servicesHarness(
    rules === null ? {} : { config: { 'services.lead_credit_rules': rules } },
  );
  const business = h.business();
  const project = await h.draft();
  await h.projects.send(h.caller, project.id, { businessIds: [business.businessId] });
  const lead = [...h.store.leads.values()][0]!;
  if (options.sponsored !== false) {
    h.store.sponsoredLeads.push({
      leadId: lead.id,
      campaignId: CAMPAIGN,
      impressionId: 'imp',
      costMillis: options.costMillis ?? 1_500_900,
    });
    h.adCredits.campaigns.set(CAMPAIGN, { businessId: business.businessId, currency: 'GBP' });
  }
  return { h, business, lead };
}

describe('asking for an invalid sponsored lead’s click back', () => {
  it('says a sponsored lead may be credited, until when, and records one request for it', async () => {
    const { h, business, lead } = await sponsoredLead();
    const at = new Date(lead.deliveredAt.getTime() + DAY);

    expect(await h.leadCredits.sponsorship(business.businessId, lead.id, at)).toEqual({
      sponsored: true,
      refusal: null,
      requestBy: new Date(lead.deliveredAt.getTime() + 15 * DAY).toISOString(),
      request: null,
    });

    const request = await h.leadCredits.request(
      business.businessId,
      lead.id,
      { reason: 'invalid_contact', note: 'The number is not in service.' },
      at,
    );
    // The click's charge, rounded down to whole minor units, in the campaign's currency.
    expect(request).toMatchObject({
      leadId: lead.id,
      businessId: business.businessId,
      reason: 'invalid_contact',
      status: 'pending',
      amountMinor: 1500,
      currency: 'GBP',
    });
    // Nothing is granted by asking.
    expect(h.adCredits.granted).toEqual([]);

    const again = await rejection(
      h.leadCredits.request(business.businessId, lead.id, { reason: 'duplicate' }, at),
    );
    expect(again).toMatchObject({
      reason: 'invalid_transition',
      details: { refusal: 'already_requested' },
    });
    expect((await h.leadCredits.sponsorship(business.businessId, lead.id, at)).refusal).toBe(
      'already_requested',
    );
  });

  it('refuses a lead that was not sponsored, one that cost nothing, and one past its window', async () => {
    const organic = await sponsoredLead({ sponsored: false });
    expect(
      await organic.h.leadCredits.sponsorship(organic.business.businessId, organic.lead.id),
    ).toMatchObject({ sponsored: false, refusal: 'not_sponsored', requestBy: null });
    expect(
      (
        await rejection(
          organic.h.leadCredits.request(organic.business.businessId, organic.lead.id, {
            reason: 'duplicate',
          }),
        )
      ).details,
    ).toEqual({ refusal: 'not_sponsored' });

    // A click worth less than one minor unit has nothing to give back.
    const free = await sponsoredLead({ costMillis: 900 });
    expect(
      (await free.h.leadCredits.sponsorship(free.business.businessId, free.lead.id)).refusal,
    ).toBe('nothing_charged');

    const late = await sponsoredLead();
    const after = new Date(late.lead.deliveredAt.getTime() + 15 * DAY + 1);
    expect(
      (
        await rejection(
          late.h.leadCredits.request(
            late.business.businessId,
            late.lead.id,
            { reason: 'wrong_service' },
            after,
          ),
        )
      ).details,
    ).toEqual({ refusal: 'window_closed' });
    // The last instant of the window is still inside it.
    const edge = new Date(late.lead.deliveredAt.getTime() + 15 * DAY);
    expect(
      (await late.h.leadCredits.sponsorship(late.business.businessId, late.lead.id, edge)).refusal,
    ).toBeNull();
  });

  it('is not open until somebody sets the window', async () => {
    const { h, business, lead } = await sponsoredLead({ rules: null });
    expect(await h.leadCredits.sponsorship(business.businessId, lead.id)).toMatchObject({
      sponsored: true,
      refusal: 'not_open',
      requestBy: null,
    });
    expect(
      (
        await rejection(
          h.leadCredits.request(business.businessId, lead.id, { reason: 'duplicate' }),
        )
      ).details,
    ).toEqual({ refusal: 'not_open' });
  });

  it('is another business’s 404, refuses a reason it does not know, and a campaign that is not its own', async () => {
    const { h, business, lead } = await sponsoredLead();
    const other = h.business();
    expect((await rejection(h.leadCredits.sponsorship(other.businessId, lead.id))).reason).toBe(
      'not_found',
    );
    expect(
      (
        await rejection(
          h.leadCredits.request(business.businessId, lead.id, { reason: 'did_not_hire_me' }),
        )
      ).reason,
    ).toBe('invalid');
    // The click was charged to somebody else's campaign: nothing of this business's to credit.
    h.adCredits.campaigns.set(CAMPAIGN, { businessId: other.businessId, currency: 'GBP' });
    expect(
      (
        await rejection(
          h.leadCredits.request(business.businessId, lead.id, { reason: 'duplicate' }),
        )
      ).details,
    ).toEqual({ refusal: 'not_sponsored' });
  });
});

describe('deciding a request', () => {
  async function pending() {
    const made = await sponsoredLead();
    await made.h.leadCredits.request(made.business.businessId, made.lead.id, {
      reason: 'outside_service_area',
    });
    return made;
  }

  it('grants the amount as ad credit when approved, once', async () => {
    const { h, business, lead } = await pending();
    const decided = await h.leadCredits.decide(
      lead.id,
      true,
      'Outside the area they serve.',
      ADMIN,
    );
    expect(decided).toMatchObject({
      status: 'approved',
      decisionNote: 'Outside the area they serve.',
      amountMinor: 1500,
    });
    expect(h.adCredits.granted).toEqual([
      expect.objectContaining({
        businessId: business.businessId,
        currency: 'GBP',
        amountMinor: 1500,
      }),
    ]);
    expect(h.store.creditRequests.get(lead.id)?.creditId).toEqual(expect.any(String));

    // Decided: a second administrator, or a second press, grants nothing more.
    const again = await rejection(h.leadCredits.decide(lead.id, true, null, ADMIN));
    expect(again.reason).toBe('invalid_transition');
    expect(h.adCredits.granted).toHaveLength(1);
  });

  it('grants nothing when rejected, and nothing when there is no such request', async () => {
    const { h, lead } = await pending();
    expect(await h.leadCredits.decide(lead.id, false, 'They did answer.', ADMIN)).toMatchObject({
      status: 'rejected',
      decisionNote: 'They did answer.',
    });
    expect(h.adCredits.granted).toEqual([]);
    expect(h.store.creditRequests.get(lead.id)?.creditId).toBeNull();
    expect((await rejection(h.leadCredits.decide(uuid(), true, null, ADMIN))).reason).toBe(
      'not_found',
    );
  });

  it('leaves the request pending when the credit could not be granted', async () => {
    const { h, lead } = await pending();
    h.adCredits.fail = true;
    await expect(h.leadCredits.decide(lead.id, true, null, ADMIN)).rejects.toThrow(
      'the ledger refused',
    );
    expect(h.store.creditRequests.get(lead.id)?.status).toBe('pending');
  });

  it('lists the queue by status', async () => {
    const { h, lead } = await pending();
    expect((await h.leadCredits.list('pending', { limit: 20, offset: 0 })).total).toBe(1);
    await h.leadCredits.decide(lead.id, false, null, ADMIN);
    expect((await h.leadCredits.list('pending', { limit: 20, offset: 0 })).items).toEqual([]);
    expect((await h.leadCredits.list(undefined, { limit: 20, offset: 0 })).items).toHaveLength(1);
  });
});
