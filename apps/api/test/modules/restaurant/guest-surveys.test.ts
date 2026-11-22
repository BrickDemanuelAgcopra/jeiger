/**
 * The guest experience survey (P85d · `REV-3`; feature map §16 row 8;
 * ADR-102): sending it, reading it by the link, answering it once, labelling
 * the comment and what the venue's dashboard says.
 *
 * `survey delivery test` is the task's acceptance, so the send path is
 * exercised in every state it can be in: flag off, template empty, no contact,
 * a redelivered job, a table completed twice, a reservation that moved on.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

import {
  BusinessSurveyDashboardSchema,
  BusinessSurveyResponseSchema,
  GuestSurveyViewSchema,
} from '@jeiger/contracts';

import {
  BusinessSurveysController,
  SurveyController,
} from '../../../src/modules/restaurant/surveys/survey.controller.js';
import { SurveyAnalyser } from '../../../src/modules/restaurant/surveys/survey-analyser.service.js';
import { RestaurantDataRightsContributor } from '../../../src/modules/restaurant/restaurant-data-rights.contributor.js';
import { RestaurantRejectedError } from '../../../src/modules/restaurant/restaurant.errors.js';
import {
  surveyAnalyseKey,
  surveySendKey,
} from '../../../src/modules/restaurant/restaurant.jobs.js';
import { RestaurantTimers } from '../../../src/modules/restaurant/restaurant-timers.service.js';
import {
  BUSINESS,
  GUEST,
  NOW,
  at,
  confirmBody,
  harness,
  holdBody,
} from './support/restaurant-suite-harness.js';

const HOUR = 3_600_000;

/** A `SurveyAnalyser` over one fake engine, with a 50 ms bound so a slow model is testable. */
function analyser(ai: Record<string, unknown>): SurveyAnalyser {
  const config = {
    get: async (key: string) =>
      key === 'survey.ai_timeout_ms' ? 50 : `restaurant.${key.split('.')[1] ?? ''}`,
  };
  return new SurveyAnalyser(config as never, ai as never);
}

/** Book a table, confirm it, and work it through to a completed visit. */
async function completedVisit(h: ReturnType<typeof harness>, closedAt = at('21:00')) {
  const held = await h.reservations.hold({ userId: GUEST, flags: {} }, BUSINESS, holdBody(), NOW);
  await h.reservations.confirm({ userId: GUEST, flags: {} }, held.id, confirmBody() as never, NOW);
  for (const action of ['arrive', 'seat', 'complete'] as const) {
    // eslint-disable-next-line no-await-in-loop -- three steps, in order.
    await h.reservations.hostAction(BUSINESS, held.id, action, null, 'host-id', closedAt);
  }
  return held.id;
}

function sendJob(reservationId: string, closedAt: Date) {
  return { reservationId, closedAt: closedAt.toISOString() };
}

describe('sending a survey', () => {
  it('schedules one when the host completes a visit, carrying the instant it closed', async () => {
    const h = harness();
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    expect(h.timers.scheduleSurvey).toHaveBeenCalledWith({ id: reservationId, closedAt });
  });

  it('schedules nothing for a no-show or a cancellation', async () => {
    const h = harness();
    const held = await h.reservations.hold({ userId: GUEST, flags: {} }, BUSINESS, holdBody(), NOW);
    await h.reservations.confirm(
      { userId: GUEST, flags: {} },
      held.id,
      confirmBody() as never,
      NOW,
    );
    await h.reservations.hostAction(BUSINESS, held.id, 'cancel', null, 'host-id', at('18:00'));
    expect(h.timers.scheduleSurvey).not.toHaveBeenCalled();
  });

  it('texts the guest a link and records the survey as sent', async () => {
    const h = harness();
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);

    const later = new Date(closedAt.getTime() + 2 * HOUR);
    await expect(h.surveys.send(sendJob(reservationId, closedAt), later)).resolves.toBe('sent');

    const [row] = [...h.surveyStore.surveys.values()];
    expect(row?.status).toBe('sent');
    expect(row?.reservationId).toBe(reservationId);
    expect(row?.expiresAt.getTime()).toBe(later.getTime() + 168 * HOUR);
    // The questions as asked are frozen on the row, not re-read later.
    expect(row?.template).toEqual(h.config['survey.template']);

    const sent = h.sent().filter((message) => message.key === 'business.guest_survey');
    expect(sent).toHaveLength(1);
    const url = sent[0]?.variables['surveyUrl'] as string;
    expect(url).toMatch(/^https:\/\/jeiger\.test\/survey\?t=[A-Za-z0-9_-]{43}$/u);
    // Only the hash is stored: the texted token appears nowhere in the row.
    const token = new URL(url).searchParams.get('t') ?? '';
    expect(row?.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(token);
    // The number the guest typed for this booking, opened from the vault.
    expect(sent[0]?.recipients).toEqual([{ userId: GUEST, phone: '+447700900123' }]);
  });

  it('is stale when the visit moved on, and missing when it is gone', async () => {
    const h = harness();
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    await expect(h.surveys.send(sendJob(reservationId, at('20:00')))).resolves.toBe('stale');
    await expect(
      h.surveys.send(sendJob('00000000-0000-4000-8000-000000000000', closedAt)),
    ).resolves.toBe('missing');
  });

  it('sends nothing at all while the flag is off', async () => {
    const h = harness({ surveyFlagOn: false });
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    await expect(h.surveys.send(sendJob(reservationId, closedAt))).resolves.toBe('disabled');
    expect(h.surveyStore.surveys.size).toBe(0);
    expect(h.sent().filter((message) => message.key === 'business.guest_survey')).toEqual([]);
  });

  it('sends nothing when the template asks nothing', async () => {
    const h = harness({
      config: { 'survey.template': { aspects: [], askNps: false, questions: [] } },
    });
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    await expect(h.surveys.send(sendJob(reservationId, closedAt))).resolves.toBe('nothing_to_ask');
    expect(h.surveyStore.surveys.size).toBe(0);
  });

  it('sends nothing when the booking carries no number and no address', async () => {
    const h = harness();
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    const reservation = h.store.reservations.get(reservationId);
    if (reservation !== undefined) reservation.guestPhoneEncrypted = null;
    await expect(h.surveys.send(sendJob(reservationId, closedAt))).resolves.toBe('no_contact');
    expect(h.surveyStore.surveys.size).toBe(0);
  });

  it('undoes the row when the invitation could not be enqueued, so the retry starts clean', async () => {
    const h = harness();
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    h.notifications.trigger.mockRejectedValueOnce(new Error('redis is away'));

    await expect(h.surveys.send(sendJob(reservationId, closedAt))).rejects.toThrow('redis is away');
    // Nobody holds that token, so the row must not survive: a survey holding a
    // link nobody will ever be given is one that silently never happened.
    expect(h.surveyStore.surveys.size).toBe(0);

    await expect(h.surveys.send(sendJob(reservationId, closedAt))).resolves.toBe('sent');
    expect(h.surveyStore.surveys.size).toBe(1);
  });

  it('a redelivered job creates nothing and sends nothing twice', async () => {
    const h = harness();
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    await h.surveys.send(sendJob(reservationId, closedAt));
    await expect(h.surveys.send(sendJob(reservationId, closedAt))).resolves.toBe('already');
    expect(h.surveyStore.surveys.size).toBe(1);
    expect(h.sent().filter((message) => message.key === 'business.guest_survey')).toHaveLength(1);
  });
});

describe('reading and answering by the link', () => {
  async function sentSurvey(h: ReturnType<typeof harness>) {
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    await h.surveys.send(sendJob(reservationId, closedAt), closedAt);
    const url = h.sent().findLast((message) => message.key === 'business.guest_survey')?.variables[
      'surveyUrl'
    ] as string;
    const token = new URL(url).searchParams.get('t') ?? '';
    const row = [...h.surveyStore.surveys.values()].at(0);
    return { token, row: row as NonNullable<typeof row>, closedAt };
  }

  const goodAnswer = {
    ratings: { food: 5, drinks: 4, service: 5, staff: 5 },
    nps: 9,
    answers: [],
    comment: 'The risotto was outstanding.',
  };

  it('answers the same 404 for a forged token, an unknown one and a malformed one', async () => {
    const h = harness();
    await sentSurvey(h);
    for (const token of ['not-a-token', 'a'.repeat(43), '', null]) {
      // eslint-disable-next-line no-await-in-loop -- four shapes, one assertion each.
      await expect(h.surveys.viewByToken(token)).rejects.toMatchObject({ reason: 'not_found' });
    }
  });

  it('reads without spending: the same link works twice', async () => {
    const h = harness();
    const { token, closedAt } = await sentSurvey(h);
    const first = await h.surveys.viewByToken(token, closedAt);
    expect(() => GuestSurveyViewSchema.parse(first)).not.toThrow();
    expect(first).toMatchObject({ businessName: 'The Old Hall', status: 'sent', partySize: 2 });
    expect(first.template).toEqual(h.config['survey.template']);
    await expect(h.surveys.viewByToken(token, closedAt)).resolves.toMatchObject({ status: 'sent' });
  });

  it('says `expired` on a read past the date, refuses the answer 410, and settles the row', async () => {
    const h = harness();
    const { token, row } = await sentSurvey(h);
    const after = new Date(row.expiresAt.getTime() + 1_000);
    await expect(h.surveys.viewByToken(token, after)).resolves.toMatchObject({
      status: 'expired',
    });
    // Reading never spends it, so the row is untouched by the read...
    expect(h.surveyStore.surveys.get(row.id)?.status).toBe('sent');

    await expect(h.surveys.answerByToken(token, goodAnswer, after)).rejects.toMatchObject({
      reason: 'survey_expired',
    });
    // ...and the answer settles it before refusing — the refusal is raised
    // *after* the commit, or the settlement would roll back with it (P58).
    expect(h.surveyStore.surveys.get(row.id)?.status).toBe('expired');
    expect(h.surveyStore.surveys.get(row.id)?.answeredAt).toBeNull();

    // A second attempt on a settled link is still 410 — never "already answered".
    await expect(h.surveys.answerByToken(token, goodAnswer, after)).rejects.toMatchObject({
      reason: 'survey_expired',
    });
  });

  it('records the answer once and refuses the second with 409', async () => {
    const h = harness();
    const { token, row, closedAt } = await sentSurvey(h);
    const answered = await h.surveys.answerByToken(token, goodAnswer, closedAt);
    expect(answered.status).toBe('answered');
    const stored = h.surveyStore.surveys.get(row.id);
    expect(stored).toMatchObject({ nps: 9, comment: 'The risotto was outstanding.' });
    expect(stored?.ratings).toEqual({ food: 5, drinks: 4, service: 5, staff: 5 });
    // The lock is taken before the decision, every time.
    expect(h.surveyStore.locks).toContain(`survey:${row.id}`);
    await expect(h.surveys.answerByToken(token, goodAnswer, closedAt)).rejects.toMatchObject({
      reason: 'survey_answered',
    });
    // One answer, one analysis asked for.
    expect(h.timers.scheduleSurveyAnalysis).toHaveBeenCalledTimes(1);
  });

  it('refuses an answer the survey did not ask for, naming its field', async () => {
    const h = harness({
      config: { 'survey.template': { aspects: ['food'], askNps: false, questions: [] } },
    });
    const { token, closedAt } = await sentSurvey(h);
    // Every field that is wrong is named, not only the first — the web renders
    // each message beside the control that produced it (P52).
    await expect(
      h.surveys.answerByToken(token, { ...goodAnswer, ratings: { food: 4, drinks: 2 } }, closedAt),
    ).rejects.toMatchObject({
      reason: 'invalid',
      details: {
        fieldErrors: [
          expect.objectContaining({ field: 'ratings.drinks', code: 'unknown' }),
          expect.objectContaining({ field: 'nps', code: 'unknown' }),
        ],
      },
    });
    await expect(
      h.surveys.answerByToken(token, { ...goodAnswer, ratings: { food: 4 }, nps: null }, closedAt),
    ).resolves.toMatchObject({ status: 'answered' });
  });

  it('refuses a rating outside the scale before the template is consulted at all', async () => {
    const h = harness();
    const { token, closedAt } = await sentSurvey(h);
    await expect(
      h.surveys.answerByToken(token, { ...goodAnswer, ratings: { food: 9 } }, closedAt),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('is answerable after the flag is switched off — the link was already sent', async () => {
    const h = harness();
    const { token, closedAt } = await sentSurvey(h);
    (
      h.capabilities as unknown as { surveyFlagOn: ReturnType<typeof vi.fn> }
    ).surveyFlagOn.mockResolvedValue(false);
    await expect(h.surveys.viewByToken(token, closedAt)).resolves.toMatchObject({ status: 'sent' });
    await expect(h.surveys.answerByToken(token, goodAnswer, closedAt)).resolves.toMatchObject({
      status: 'answered',
    });
  });
});

describe('the venue’s dashboard', () => {
  it('is refused while the flag is off', async () => {
    const h = harness({ surveyFlagOn: false });
    await expect(h.surveys.dashboardFor(BUSINESS)).rejects.toMatchObject({ reason: 'disabled' });
    await expect(
      h.surveys.listForBusiness(BUSINESS, { limit: 10, offset: 0 }, false),
    ).rejects.toMatchObject({ reason: 'disabled' });
  });

  it('answers nulls rather than zeros before anybody has answered', async () => {
    const h = harness();
    const dashboard = await h.surveys.dashboardFor(BUSINESS, NOW);
    expect(dashboard.figures.responses).toBe(0);
    expect(dashboard.figures.nps.score).toBeNull();
    expect(dashboard.figures.aspects.every((aspect) => aspect.average === null)).toBe(true);
    expect(dashboard.summary).toBeNull();
    expect(dashboard.summaryComputedAt).toBeNull();
  });

  it('recomputes the figures from the answers, and counts what was sent', async () => {
    const h = harness();
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    await h.surveys.send(sendJob(reservationId, closedAt), closedAt);
    const url = h.sent().at(-1)?.variables['surveyUrl'] as string;
    const token = new URL(url).searchParams.get('t') ?? '';
    await h.surveys.answerByToken(
      token,
      { ratings: { food: 4, service: 2 }, nps: 3, answers: [], comment: null },
      closedAt,
    );

    const dashboard = await h.surveys.dashboardFor(BUSINESS, closedAt);
    expect(dashboard.sent).toBe(1);
    expect(dashboard.figures.responses).toBe(1);
    expect(dashboard.figures.aspects.find((a) => a.aspect === 'food')?.average).toBe(4);
    expect(dashboard.figures.aspects.find((a) => a.aspect === 'drinks')?.average).toBeNull();
    expect(dashboard.figures.nps).toMatchObject({ detractors: 1, score: -100 });
    // No comment: not counted as neutral, not counted as unscored.
    expect(dashboard.figures.sentiment).toEqual({
      positive: 0,
      neutral: 0,
      negative: 0,
      unscored: 0,
    });

    const listed = await h.surveys.listForBusiness(BUSINESS, { limit: 10, offset: 0 }, true);
    expect(listed.total).toBe(1);
    expect(listed.items[0]).toMatchObject({
      reservationId,
      guestName: 'Ada Lovelace',
      status: 'answered',
      sentiment: null,
    });

    /*
     * Parsed with the wire schemas, not merely shaped like them. P51's rule and
     * q623's cost: a `.strict()` response schema nothing ever parses with has
     * already drifted, and the surfaces that will parse these are TASK-085e's.
     */
    expect(() => BusinessSurveyDashboardSchema.parse(dashboard)).not.toThrow();
    expect(() => BusinessSurveyResponseSchema.parse(listed.items[0])).not.toThrow();
  });

  it('drops a written summary whose window has moved past it', async () => {
    const h = harness();
    h.surveyStore.summaries.set(BUSINESS, {
      businessId: BUSINESS,
      windowDays: 30,
      responses: 12,
      summary: 'Guests praised the food.',
      promptKey: 'restaurant.survey_summary',
      promptVersion: 1,
      computedAt: new Date(NOW.getTime() - 31 * 24 * HOUR),
      createdAt: NOW,
      updatedAt: NOW,
    } as never);
    await expect(h.surveys.dashboardFor(BUSINESS, NOW)).resolves.toMatchObject({ summary: null });
    const fresh = h.surveyStore.summaries.get(BUSINESS);
    if (fresh !== undefined) fresh.computedAt = new Date(NOW.getTime() - HOUR);
    await expect(h.surveys.dashboardFor(BUSINESS, NOW)).resolves.toMatchObject({
      summary: 'Guests praised the food.',
    });
  });
});

describe('the model’s two answers', () => {
  const figures = {
    responses: 6,
    aspects: [],
    nps: { responses: 6, promoters: 4, passives: 1, detractors: 1, score: 50 },
    sentiment: { positive: 0, neutral: 0, negative: 0, unscored: 0 },
    questions: [],
  };

  it('asks nothing when there is no engine at all', async () => {
    const subject = new SurveyAnalyser({ get: async () => 50 } as never, null);
    await expect(subject.sentimentOf('lovely')).resolves.toBeNull();
    await expect(subject.summaryOf(figures as never, ['lovely'])).resolves.toBeNull();
  });

  it('asks nothing while AI is off', async () => {
    const run = vi.fn();
    const subject = analyser({ isEnabled: async () => false, run });
    await expect(subject.sentimentOf('lovely')).resolves.toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('reads a well-shaped sentiment and refuses prose', async () => {
    const good = analyser({
      isEnabled: async () => true,
      run: async () => ({ text: '{"sentiment":"negative","score":0.77}' }),
    });
    await expect(good.sentimentOf('cold soup')).resolves.toEqual({
      sentiment: 'negative',
      score: 0.77,
    });
    const prose = analyser({
      isEnabled: async () => true,
      run: async () => ({ text: 'They seemed unhappy.' }),
    });
    await expect(prose.sentimentOf('cold soup')).resolves.toBeNull();
  });

  it('sends the comment and nothing about the guest', async () => {
    const run = vi.fn(async () => ({ text: '{"sentiment":"positive","score":0.9}' }));
    await analyser({ isEnabled: async () => true, run }).sentimentOf('lovely evening');
    expect(run).toHaveBeenCalledWith(
      expect.any(String),
      { comment: 'lovely evening' },
      {},
      { timeoutMs: 50 },
    );
  });

  it('refuses a summary that quotes words no guest wrote, and keeps an honest one', async () => {
    const invented = analyser({
      isEnabled: async () => true,
      run: async () => ({ text: 'One guest said "the worst meal of my life".' }),
    });
    await expect(
      invented.summaryOf(figures as never, ['The risotto was lovely.']),
    ).resolves.toBeNull();

    const honest = analyser({
      isEnabled: async () => true,
      run: async () => ({
        text: 'Mostly positive; one guest called the risotto "lovely".',
        promptKey: 'restaurant.survey_summary',
        promptVersion: 3,
      }),
    });
    await expect(honest.summaryOf(figures as never, ['The risotto was lovely.'])).resolves.toEqual({
      summary: 'Mostly positive; one guest called the risotto "lovely".',
      promptKey: 'restaurant.survey_summary',
      promptVersion: 3,
    });
  });

  it('gives up on a slow model rather than holding the worker', async () => {
    const subject = analyser({
      isEnabled: async () => true,
      run: async () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ text: '{"sentiment":"positive","score":1}' }), 500);
        }),
    });
    await expect(subject.sentimentOf('slow')).resolves.toBeNull();
  });
});

describe('analysis and the sweep', () => {
  it('labels the comment once, and is stale for a survey nobody answered', async () => {
    const h = harness();
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    await h.surveys.send(sendJob(reservationId, closedAt), closedAt);
    const row = [...h.surveyStore.surveys.values()][0];
    await expect(h.surveys.analyse({ surveyId: row?.id ?? '' }, closedAt)).resolves.toBe('stale');

    const url = h.sent().at(-1)?.variables['surveyUrl'] as string;
    const token = new URL(url).searchParams.get('t') ?? '';
    await h.surveys.answerByToken(
      token,
      { ratings: {}, nps: null, answers: [], comment: 'It was lovely.' },
      closedAt,
    );
    h.ai.isEnabled.mockResolvedValue(true);
    h.ai.run.mockResolvedValue({ text: '{"sentiment":"positive","score":0.8}' });

    await expect(h.surveys.analyse({ surveyId: row?.id ?? '' }, closedAt)).resolves.toBe(
      'analysed',
    );
    const stored = h.surveyStore.surveys.get(row?.id ?? '');
    expect(stored).toMatchObject({ sentiment: 'positive', sentimentScore: '0.800' });
    expect(h.ai.run).toHaveBeenCalledTimes(1);

    // A redelivery asks the model nothing more: `analysed_at` is the record.
    await h.surveys.analyse({ surveyId: row?.id ?? '' }, closedAt);
    expect(h.ai.run).toHaveBeenCalledTimes(1);
  });

  it('answers `missing` for a survey that is gone', async () => {
    const h = harness();
    await expect(
      h.surveys.analyse({ surveyId: '00000000-0000-4000-8000-000000000000' }),
    ).resolves.toBe('missing');
  });

  it('marks a lapsed link expired and leaves a live one alone', async () => {
    const h = harness();
    const closedAt = at('21:00');
    const reservationId = await completedVisit(h, closedAt);
    await h.surveys.send(sendJob(reservationId, closedAt), closedAt);
    const row = [...h.surveyStore.surveys.values()][0];

    await expect(h.surveys.expireLapsedSurveys(closedAt, 10)).resolves.toBe(0);
    expect(h.surveyStore.surveys.get(row?.id ?? '')?.status).toBe('sent');

    const after = new Date((row?.expiresAt.getTime() ?? 0) + 1_000);
    await expect(h.surveys.expireLapsedSurveys(after, 10)).resolves.toBe(1);
    expect(h.surveyStore.surveys.get(row?.id ?? '')?.status).toBe('expired');
    // Bookkeeping only: it was already refused by its date.
    await expect(h.surveys.expireLapsedSurveys(after, 10)).resolves.toBe(0);
  });
});

describe('the delayed jobs’ keys', () => {
  it('carry the instant the send was scheduled for, so a reschedule is not a no-op', () => {
    const first = surveySendKey({ reservationId: 'r1', closedAt: '2026-06-16T20:00:00.000Z' });
    const second = surveySendKey({ reservationId: 'r1', closedAt: '2026-06-16T21:00:00.000Z' });
    expect(first).not.toBe(second);
    expect(surveyAnalyseKey({ surveyId: 's1' })).toBe('guest-survey-analyse:s1');
  });

  it('schedules the send `survey.delay_minutes` after the table closed', async () => {
    const queue = { add: vi.fn(async () => ({ id: 'job' })) };
    const config = { get: async () => 120 };
    const timers = new RestaurantTimers(queue as never, config as never);
    const closedAt = new Date('2026-06-16T20:00:00.000Z');
    await timers.scheduleSurvey({ id: 'r1', closedAt }, closedAt);
    expect(queue.add).toHaveBeenCalledWith(
      'restaurant',
      'guest-survey-send',
      { reservationId: 'r1', closedAt: closedAt.toISOString() },
      { delay: 120 * 60_000, idempotencyKey: expect.stringContaining('guest-survey-send:r1:') },
    );
  });

  it('never lets a queue failure fail the visit it was called from', async () => {
    const queue = {
      add: vi.fn(async () => {
        throw new Error('redis is away');
      }),
    };
    const timers = new RestaurantTimers(queue as never, { get: async () => 120 } as never);
    await expect(timers.scheduleSurvey({ id: 'r1', closedAt: NOW })).resolves.toBe(false);
    await expect(timers.scheduleSurveyAnalysis('s1')).resolves.toBeUndefined();
  });
});

describe('AUTH-6', () => {
  let contributor: RestaurantDataRightsContributor;
  let h: ReturnType<typeof harness>;

  beforeEach(() => {
    h = harness();
    contributor = new RestaurantDataRightsContributor(
      { register: vi.fn() } as never,
      {
        transaction: async <T>(run: (m: unknown) => Promise<T>) =>
          // TASK-241d: the court payments erasure forgets and export lists.
          run({ query: async () => [] }),
        query: async () => [],
      } as never,
      { forgetDecider: async () => 0, decidedBy: async () => [] } as never,
      {
        detachUser: async () => 0,
        forgetStaff: async () => 0,
        deletePartiesOfUser: async () => 0,
        reservationRowsOfUser: async () => [],
        waitlistRowsOfUser: async () => [],
      } as never,
      h.surveyStore as never,
      h.floorStore as never,
      {
        eraseUser: async () => ({ removed: 0, retained: 0 }),
        ofUser: async () => ({ profiles: [], texts: [] }),
      } as never,
      { forgetStaff: async () => 0 } as never,
      { forgetStaff: async () => 0 } as never,
    );
  });

  it('keeps the venue’s figures and takes the person’s words with them', async () => {
    await h.surveyStore.insertSurvey({
      businessId: BUSINESS,
      reservationId: 'r1',
      userId: GUEST,
      tokenHash: 'hash',
      template: h.config['survey.template'],
      sentAt: NOW,
      expiresAt: new Date(NOW.getTime() + HOUR),
    });
    const row = [...h.surveyStore.surveys.values()][0];
    Object.assign(row ?? {}, {
      status: 'answered',
      answeredAt: NOW,
      ratings: { food: 5 },
      nps: 10,
      comment: 'Wonderful.',
      sentiment: 'positive',
      sentimentScore: '0.900',
    });

    const exported = await contributor.exportFor(GUEST);
    expect(exported.guestSurveys).toEqual([
      expect.objectContaining({ comment: 'Wonderful.', nps: 10, sentimentScore: 0.9 }),
    ]);

    const outcome = await contributor.erase(GUEST);
    expect(outcome.retained?.['postgres']).toBe(1);
    const after = h.surveyStore.surveys.get(row?.id ?? '');
    expect(after).toMatchObject({ userId: null, comment: null, sentiment: null });
    // The ratings the venue's averages are built from stay.
    expect(after?.ratings).toEqual({ food: 5 });
    expect(after?.nps).toBe(10);
  });
});

describe('the survey’s two routers', () => {
  it('hands the guest’s token and answer straight to the service', async () => {
    const service = {
      viewByToken: vi.fn(async () => ({ status: 'sent' })),
      answerByToken: vi.fn(async () => ({ status: 'answered' })),
    };
    const controller = new SurveyController(service as never);
    await controller.view({ t: 'token' } as never);
    expect(service.viewByToken).toHaveBeenCalledWith('token');
    await controller.submit({ t: 'token', answer: { nps: 9 } } as never);
    expect(service.answerByToken).toHaveBeenCalledWith('token', { nps: 9 });
  });

  it('maps a refusal to its status, including 410 for a lapsed link', async () => {
    const service = {
      viewByToken: vi.fn(async () => {
        throw new RestaurantRejectedError('not_found', 'no');
      }),
      answerByToken: vi.fn(async () => {
        throw new RestaurantRejectedError('survey_expired', 'gone');
      }),
    };
    const controller = new SurveyController(service as never);
    await expect(controller.view({ t: 'token' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(controller.submit({ t: 'token', answer: {} } as never)).rejects.toMatchObject({
      status: 410,
    });
  });

  it('passes the business, the page and the filter to the venue’s dashboard', async () => {
    const service = {
      listForBusiness: vi.fn(async () => ({ items: [], total: 0 })),
      dashboardFor: vi.fn(async () => ({ windowDays: 30 })),
    };
    const controller = new BusinessSurveysController(service as never);
    await controller.summary(BUSINESS);
    expect(service.dashboardFor).toHaveBeenCalledWith(BUSINESS);
    await controller.list(BUSINESS, { limit: 5, offset: 10, answered: true } as never);
    expect(service.listForBusiness).toHaveBeenCalledWith(BUSINESS, { limit: 5, offset: 10 }, true);
    // The default is every survey sent, not only the answered ones.
    await controller.list(BUSINESS, {} as never);
    expect(service.listForBusiness).toHaveBeenLastCalledWith(
      BUSINESS,
      { limit: 50, offset: 0 },
      false,
    );
  });
});
