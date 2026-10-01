/**
 * P100d · `NET-1`, `RSVP-1` — the registration form builder in `modules/rsvp`
 * (ADR-139): the real settings, RSVP and export services over the P48 fakes,
 * with the real `RegistrationFormPolicy` resolving config, the
 * `registration_form_builder` flag and the profile catalogue's region rule.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SENSITIVE_FIELD_RULES,
  FormFieldSchema,
  type FormField,
  type RsvpWrite,
} from '@jeiger/contracts';

import {
  AnswerRetention,
  ANSWER_RETENTION_JOB,
  ANSWER_RETENTION_MAX_PAGES,
  ANSWER_RETENTION_PAGE,
} from '../../../src/modules/rsvp/forms/answer-retention.service.js';
import {
  readAnswers,
  readQuestions,
  writeQuestions,
} from '../../../src/modules/rsvp/forms/form-columns.js';
import { RSVP_QUEUE } from '../../../src/modules/rsvp/waitlist/waitlist-timers.service.js';
import {
  actor,
  ALICE,
  BOB,
  CAROL,
  EVENT,
  facts,
  harness,
  HOST,
  NOW,
  ORGANIZER,
  refusal,
  STARTS,
  STRANGER,
  type Harness,
} from './support/rsvp-fakes.js';

let h: Harness;
beforeEach(() => {
  h = harness();
});

const field = (raw: Record<string, unknown>): FormField =>
  FormFieldSchema.parse({ label: `Question ${String(raw.id)}`, ...raw });

/** Open RSVPs with these questions, as the organizer in `country`. */
async function openAs(questions: FormField[], country?: string) {
  return h.settings.set(
    actor(ORGANIZER, country),
    EVENT,
    {
      capacity: 10,
      maxGuests: 2,
      questions,
      waitlistEnabled: false,
      opensAt: new Date(NOW.getTime() - 86_400_000).toISOString(),
    },
    100,
    NOW,
  );
}

const going = (answers: RsvpWrite['answers']): RsvpWrite => ({
  response: 'going',
  guests: 0,
  answers,
});

const religion = field({
  id: 'faith',
  type: 'text',
  label: 'Your religion, if you would like a quiet room',
  sensitive: 'religion',
});

/* -------------------------------------------------------------- the builder */

describe('saving a form', () => {
  it('takes every §27 type, a condition and a consent with the builder on', async () => {
    // Twelve questions: past `rsvp.max_questions`' shipped ten, which is the console's to raise.
    h.config['rsvp.max_questions'] = 20;
    const form = [
      field({ id: 'name', type: 'text', required: true }),
      field({ id: 'bio', type: 'textarea' }),
      field({ id: 'age', type: 'number', min: 18, max: 120, integer: true }),
      field({ id: 'mail', type: 'email' }),
      field({ id: 'tel', type: 'phone' }),
      field({ id: 'size', type: 'dropdown', options: ['S', 'M', 'L'] }),
      field({ id: 'bring', type: 'radio', options: ['yes', 'no'] }),
      field({ id: 'dish', type: 'text', showWhen: { fieldId: 'bring', equals: 'yes' } }),
      field({ id: 'vip', type: 'checkbox' }),
      field({ id: 'topics', type: 'multi_select', options: ['a', 'b', 'c'], maxSelections: 2 }),
      field({ id: 'arrive', type: 'date' }),
      field({
        id: 'terms',
        type: 'consent',
        label: 'I accept the code of conduct',
        required: true,
      }),
    ];
    const view = await openAs(form);
    expect(view.questions.map((question) => question.type)).toEqual(
      form.map((question) => question.type),
    );
    expect(h.resolver.can).toHaveBeenCalledWith(expect.anything(), 'registration.forms', {
      consume: false,
    });
    expect(view.restrictedQuestionIds).toEqual([]);
  });

  it('holds a form to what P48 could say while the builder flag is off — or unreadable', async () => {
    h.flagsOff.add('registration_form_builder');
    expect(await refusal(() => openAs([field({ id: 'tel', type: 'phone' })]))).toMatchObject({
      reason: 'invalid',
      details: { field: 'questions', questionId: 'tel', problem: 'builder_unavailable' },
    });
    // A P48 form still saves, so switching the builder off takes nothing away.
    const legacy = ['short_text', 'long_text', 'yes_no'].map((type, index) =>
      FormFieldSchema.parse({ id: `q${index}`, type, label: 'Q' }),
    );
    await expect(openAs(legacy)).resolves.toMatchObject({ questions: legacy });

    h.flagsOff.clear();
    h.flagsThrowOn.add('registration_form_builder');
    expect(
      (await refusal(() => openAs([field({ id: 'tel', type: 'phone' })]))).details,
    ).toMatchObject({ problem: 'builder_unavailable' });
  });

  it('lets an organizer change anything else after the builder is switched off, but not add to the form', async () => {
    const form = [field({ id: 'tel', type: 'phone' }), religion];
    await openAs(form);
    h.flagsOff.add('registration_form_builder');
    // The view hands the form back as the client will resend it.
    const current = (await h.settings.view(ORGANIZER, EVENT)).questions;
    await expect(
      h.settings.set(
        actor(ORGANIZER),
        EVENT,
        { capacity: 20, maxGuests: 2, questions: current, waitlistEnabled: false },
        100,
        NOW,
      ),
    ).resolves.toMatchObject({ capacity: 20 });
    expect(
      (await refusal(() => openAs([...current, field({ id: 'day', type: 'date' })]))).details,
    ).toMatchObject({ questionId: 'day', problem: 'builder_unavailable' });
  });

  it('refuses a type the region’s list leaves out, reporting every problem', async () => {
    h.config['rsvp.form_field_types'] = ['text', 'textarea'];
    const refused = await refusal(() =>
      openAs([field({ id: 'tel', type: 'phone' }), field({ id: 'day', type: 'date' })]),
    );
    expect(refused.details).toMatchObject({ questionId: 'tel', problem: 'type_unavailable' });
    expect(refused.details?.['problems']).toHaveLength(2);
  });

  it('keeps P48’s limits and their `limit` detail', async () => {
    h.config['rsvp.max_questions'] = 1;
    const two = [field({ id: 'a', type: 'text' }), field({ id: 'b', type: 'text' })];
    expect((await refusal(() => openAs(two))).details).toMatchObject({
      problem: 'too_many_fields',
      limit: 1,
    });
  });

  it('makes a sensitive question declare itself, stay optional, and follow the region', async () => {
    const undeclared = field({ id: 'faith', type: 'text', label: 'What is your religion?' });
    expect((await refusal(() => openAs([undeclared]))).details).toMatchObject({
      questionId: 'faith',
      problem: 'sensitive_undeclared',
    });
    await expect(openAs([religion])).resolves.toMatchObject({ questions: [religion] });

    // Each case below adds the question afresh: a saved, unchanged one is not re-judged.
    h.store.settings.clear();
    // Where the profile catalogue does not offer religion, neither may a form.
    h.regionHides.set('DE', ['religion']);
    expect((await refusal(() => openAs([religion], 'DE'))).details).toMatchObject({
      problem: 'sensitive_refused',
    });
    expect(h.regions.offeredIn).toHaveBeenCalledWith('DE');
    // A catalogue that cannot be read refuses all four, never none.
    expect((await refusal(() => openAs([religion], 'XX'))).details).toMatchObject({
      problem: 'sensitive_refused',
    });
    // And the config row can refuse a category outright.
    const blocked = structuredClone([...DEFAULT_SENSITIVE_FIELD_RULES]);
    for (const rule of blocked) if (rule.key === 'religion') rule.allowed = false;
    h.config['rsvp.form_sensitive_fields'] = blocked;
    expect((await refusal(() => openAs([religion], 'GB'))).details).toMatchObject({
      problem: 'sensitive_refused',
    });
  });
});

/* ------------------------------------------------------- the builder's read */

describe('the builder’s rules (GET …/rsvp-settings/form-rules, P100j)', () => {
  it('states what a save would hold this organizer to', async () => {
    h.config['rsvp.form_field_types'] = ['text', 'phone', 'consent'];
    h.config['rsvp.max_questions'] = 7;
    const rules = await h.settings.formRulesFor(actor(ORGANIZER, 'GB'), EVENT);
    expect(rules).toMatchObject({
      builder: true,
      maxFields: 7,
      labelMaxLength: h.config['rsvp.question_max_length'],
      answerMaxLength: h.config['rsvp.answer_max_length'],
      fieldTypes: ['text', 'phone', 'consent'],
      answersExport: true,
    });
    expect(rules.sensitive.map((rule) => [rule.key, rule.allowed])).toEqual(
      DEFAULT_SENSITIVE_FIELD_RULES.map((rule) => [rule.key, true]),
    );
  });

  it('says the builder is off when the flag is off or unreadable', async () => {
    h.flagsOff.add('registration_form_builder');
    expect((await h.settings.formRulesFor(actor(ORGANIZER), EVENT)).builder).toBe(false);
    h.flagsOff.clear();
    h.flagsThrowOn.add('registration_form_builder');
    expect((await h.settings.formRulesFor(actor(ORGANIZER), EVENT)).builder).toBe(false);
  });

  it('folds the organizer’s region and the config row into each category', async () => {
    h.regionHides.set('DE', ['religion']);
    const blocked = structuredClone([...DEFAULT_SENSITIVE_FIELD_RULES]);
    for (const rule of blocked) if (rule.key === 'health') rule.allowed = false;
    h.config['rsvp.form_sensitive_fields'] = blocked;
    const refused = (await h.settings.formRulesFor(actor(ORGANIZER, 'DE'), EVENT)).sensitive
      .filter((rule) => !rule.allowed)
      .map((rule) => rule.key);
    expect(refused).toEqual(['religion', 'health']);
    // A catalogue that cannot be read refuses the four dating categories, never none.
    const unknown = (await h.settings.formRulesFor(actor(ORGANIZER, 'XX'), EVENT)).sensitive
      .filter((rule) => !rule.allowed)
      .map((rule) => rule.key);
    expect(unknown).toEqual(['ethnicity', 'orientation', 'religion', 'political_views', 'health']);
  });

  it('says whether the editor’s role may export the answers', async () => {
    h.config['rsvp.answers_export'] = { roles: ['host'], includeSensitive: false };
    expect((await h.settings.formRulesFor(actor(ORGANIZER), EVENT)).answersExport).toBe(false);
  });

  it('is a 404 for a host, an attendee and a stranger alike', async () => {
    const refused = await Promise.all(
      [HOST, ALICE, STRANGER].map((caller) =>
        refusal(() => h.settings.formRulesFor(actor(caller), EVENT)),
      ),
    );
    expect(refused.map((denial) => denial.reason)).toEqual(['not_found', 'not_found', 'not_found']);
  });
});

/* ---------------------------------------------------------------- answering */

describe('answering a form', () => {
  it('stores each kind of value and names the field it refuses', async () => {
    await openAs([
      field({ id: 'topics', type: 'multi_select', options: ['a', 'b', 'c'] }),
      field({ id: 'vip', type: 'checkbox' }),
      field({ id: 'terms', type: 'consent', label: 'I agree', required: true }),
    ]);
    expect(
      await refusal(() =>
        h.rsvps.respond(actor(ALICE), EVENT, going([{ questionId: 'vip', value: true }]), NOW),
      ),
    ).toMatchObject({ reason: 'answer_required', details: { questionId: 'terms' } });
    expect(
      await refusal(() =>
        h.rsvps.respond(
          actor(ALICE),
          EVENT,
          going([
            { questionId: 'topics', value: ['a', 'z'] },
            { questionId: 'terms', value: true },
          ]),
          NOW,
        ),
      ),
    ).toMatchObject({
      reason: 'invalid',
      details: { field: 'answers', questionId: 'topics', problem: 'not_an_option' },
    });
    const view = await h.rsvps.respond(
      actor(ALICE),
      EVENT,
      going([
        { questionId: 'terms', value: true },
        { questionId: 'topics', value: ['c', 'a'] },
        { questionId: 'vip', value: false },
      ]),
      NOW,
    );
    expect(view.answers).toEqual([
      { questionId: 'topics', value: ['c', 'a'] },
      { questionId: 'vip', value: false },
      { questionId: 'terms', value: true },
    ]);
  });

  it('does not ask a respondent what their region refuses, and refuses their answer to it', async () => {
    await openAs([religion]);
    h.regionHides.set('DE', ['religion']);
    expect(await h.settings.view(BOB, EVENT, 'DE')).toMatchObject({
      restrictedQuestionIds: ['faith'],
    });
    expect(await h.settings.view(BOB, EVENT, 'GB')).toMatchObject({ restrictedQuestionIds: [] });
    expect(
      await refusal(() =>
        h.rsvps.respond(actor(BOB, 'DE'), EVENT, going([{ questionId: 'faith', value: 'x' }]), NOW),
      ),
    ).toMatchObject({ reason: 'invalid', details: { questionId: 'faith', problem: 'not_asked' } });
    await expect(h.rsvps.respond(actor(BOB, 'DE'), EVENT, going([]), NOW)).resolves.toMatchObject({
      status: 'going',
    });
    await expect(
      h.rsvps.respond(actor(CAROL, 'GB'), EVENT, going([{ questionId: 'faith', value: 'x' }]), NOW),
    ).resolves.toMatchObject({ answers: [{ questionId: 'faith', value: 'x' }] });
  });

  it('reads a form with no sensitive question without asking the profile module', async () => {
    await openAs([field({ id: 'a', type: 'text' })]);
    h.regions.offeredIn.mockClear();
    await h.settings.view(BOB, EVENT, 'DE');
    await h.rsvps.respond(actor(BOB, 'DE'), EVENT, going([]), NOW);
    expect(h.regions.offeredIn).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------- export */

describe('the answers export (export/consent permissions)', () => {
  async function seed() {
    await openAs([
      field({ id: 'diet', type: 'text', label: 'Dietary needs' }),
      religion,
      field({ id: 'topics', type: 'multi_select', options: ['a', 'b'] }),
    ]);
    await h.rsvps.respond(
      actor(ALICE),
      EVENT,
      going([
        { questionId: 'diet', value: '=HYPERLINK("http://x")' },
        { questionId: 'faith', value: 'quiet room please' },
        { questionId: 'topics', value: ['a', 'b'] },
      ]),
      NOW,
    );
    await h.rsvps.respond(actor(BOB), EVENT, going([{ questionId: 'diet', value: 'vegan' }]), NOW);
    await h.rsvps.respond(actor(CAROL), EVENT, going([]), NOW);
    await h.rsvps.cancel(CAROL, EVENT, NOW);
  }

  it('gives the editor every Going/Maybe row, sensitive columns left out, cells inert, audited', async () => {
    await seed();
    const file = await h.answersExport.export(actor(ORGANIZER), EVENT);
    const [header, ...rows] = file.csv.trimEnd().split('\r\n');
    expect(header).toBe(
      '"user_id","display_name","status","guests","responded_at","Dietary needs [diet]","Question topics [topics]"',
    );
    expect(rows).toHaveLength(2);
    expect(file.csv).not.toContain('quiet room');
    expect(file.csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(file.csv).toContain('"a; b"');
    expect(file.filename).toBe(`event-${EVENT}-answers.csv`);
    expect(h.audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'rsvp.answers.export',
        entityId: EVENT,
        after: { rows: 2, questions: 2, sensitiveLeftOut: 1, role: 'editor' },
      }),
    );
  });

  it('puts the sensitive column on only when the policy includes it', async () => {
    await seed();
    h.config['rsvp.answers_export'] = { roles: ['editor'], includeSensitive: true };
    const file = await h.answersExport.export(actor(ORGANIZER), EVENT);
    expect(file.csv).toContain('quiet room please');
  });

  it('refuses a host until the policy names hosts, and 404s anybody without a role', async () => {
    await seed();
    expect(await refusal(() => h.answersExport.export(actor(HOST), EVENT))).toMatchObject({
      reason: 'export_not_permitted',
      details: { role: 'host' },
    });
    h.config['rsvp.answers_export'] = { roles: ['editor', 'host'], includeSensitive: false };
    await expect(h.answersExport.export(actor(HOST), EVENT)).resolves.toMatchObject({
      filename: expect.any(String),
    });
    const outsiders = await Promise.all(
      [ALICE, STRANGER].map((outsider) =>
        refusal(() => h.answersExport.export(actor(outsider), EVENT)),
      ),
    );
    expect(outsiders.map((refused) => refused.reason)).toEqual(['not_found', 'not_found']);
    h.config['rsvp.answers_export'] = { roles: [], includeSensitive: true };
    expect((await refusal(() => h.answersExport.export(actor(ORGANIZER), EVENT))).reason).toBe(
      'export_not_permitted',
    );
  });

  it('is a 404 on an event that never opened RSVPs', async () => {
    expect((await refusal(() => h.answersExport.export(actor(ORGANIZER), EVENT))).reason).toBe(
      'not_found',
    );
  });
});

/* ------------------------------------------------------------- old rows */

describe('rows P48 wrote', () => {
  it('read as the builder’s fields, answers untouched', () => {
    const stored = [
      { id: 'diet', type: 'short_text', label: 'Diet?', required: false },
      { id: 'bio', type: 'long_text', label: 'About you', required: false },
      { id: 'size', type: 'single_select', label: 'Shirt', required: true, options: ['S', 'M'] },
      { id: 'photo', type: 'yes_no', label: 'Photos ok?', required: false },
    ];
    expect(readQuestions(stored).map((question) => [question.type, question.options])).toEqual([
      ['text', undefined],
      ['textarea', undefined],
      ['dropdown', ['S', 'M']],
      ['radio', ['yes', 'no']],
    ]);
    expect(readAnswers([{ questionId: 'photo', value: 'yes' }])).toEqual([
      { questionId: 'photo', value: 'yes' },
    ]);
    expect(readQuestions(null)).toEqual([]);
    expect(readAnswers('nonsense')).toEqual([]);
    // Something no release wrote is kept, not dropped.
    expect(readQuestions([{ id: 'x', type: 'mystery', label: 'X' }])).toHaveLength(1);
  });

  it('are what a form P48 could have asked is written as — and every form reads back unchanged', () => {
    const form = [
      field({ id: 'a', type: 'text', required: true }),
      field({ id: 'b', type: 'textarea' }),
      field({ id: 'c', type: 'dropdown', options: ['x', 'y'] }),
      field({ id: 'd', type: 'radio', options: ['yes', 'no'] }),
      field({ id: 'e', type: 'radio', options: ['red', 'blue'] }),
      field({ id: 'f', type: 'text', showWhen: { fieldId: 'a' } }),
      field({ id: 'g', type: 'email' }),
    ];
    const stored = JSON.parse(JSON.stringify(writeQuestions(form))) as { type: string }[];
    expect(stored.map((question) => question.type)).toEqual([
      'short_text',
      'long_text',
      'single_select',
      'yes_no',
      'radio',
      'text',
      'email',
    ]);
    expect(readQuestions(stored)).toEqual(JSON.parse(JSON.stringify(form)));
  });
});

/* ---------------------------------------------------------------- retention */

const DAY = 86_400_000;

function sweeper(options: {
  days?: number;
  candidates?: { eventId: string; closesAt: Date }[][];
  ends?: Map<string, Date | null | undefined>;
}) {
  const pages = [...(options.candidates ?? [])];
  const store = {
    answerRetentionCandidates: vi.fn(
      async (_before: Date, _after?: { eventId: string; closesAt: Date }, _limit?: number) =>
        pages.shift() ?? [],
    ),
    clearAnswers: vi.fn(async (eventId: string) => (eventId.endsWith('empty') ? 0 : 3)),
  };
  const config = {
    get: vi.fn(async () => {
      if (options.days === undefined) throw new Error('no row for that key');
      return options.days;
    }),
  };
  const events = {
    factsFor: vi.fn(async (eventId: string) => {
      if (!options.ends?.has(eventId)) return facts({ eventId });
      const starts = options.ends.get(eventId);
      return starts === undefined
        ? undefined
        : facts({ eventId, startsAt: starts, durationMin: 60 });
    }),
  };
  const queues = { add: vi.fn(async () => ({ id: 'job' })) };
  const retention = new AnswerRetention(
    store as never,
    config as never,
    events as never,
    queues as never,
  );
  return { retention, store, events, queues, config };
}

/** One full page of candidates, numbered so each page's events differ. */
function candidatePage(n: number): { eventId: string; closesAt: Date }[] {
  return Array.from({ length: ANSWER_RETENTION_PAGE }, (_, index) => ({
    eventId: `p${n}-${index}`,
    closesAt: new Date(index),
  }));
}

describe('answer retention (the rsvp queue’s answer-retention job)', () => {
  it('does nothing until somebody sets a period', async () => {
    const s = sweeper({ candidates: [[{ eventId: 'e1', closesAt: new Date(0) }]] });
    await expect(s.retention.sweep(NOW)).resolves.toEqual({
      job: ANSWER_RETENTION_JOB,
      acted: false,
      events: 0,
      rows: 0,
      more: false,
    });
    expect(s.store.answerRetentionCandidates).not.toHaveBeenCalled();
  });

  it('clears an event that ended before the cut-off, keeps one that has not, and anchors a deleted event on its deadline', async () => {
    const cutoff = new Date(NOW.getTime() - 30 * DAY);
    const s = sweeper({
      days: 30,
      candidates: [
        [
          { eventId: 'ended', closesAt: new Date(cutoff.getTime() - 10 * DAY) },
          // RSVPs closed long ago, but the event is weeks away: keep its answers.
          { eventId: 'upcoming', closesAt: new Date(cutoff.getTime() - 10 * DAY) },
          { eventId: 'deleted', closesAt: new Date(cutoff.getTime() - DAY) },
          { eventId: 'unscheduled', closesAt: new Date(cutoff.getTime() - DAY) },
          { eventId: 'ended-empty', closesAt: new Date(cutoff.getTime() - DAY) },
        ],
      ],
      ends: new Map<string, Date | null | undefined>([
        ['ended', new Date(cutoff.getTime() - 2 * DAY)],
        ['upcoming', STARTS],
        ['deleted', undefined],
        ['unscheduled', null],
        ['ended-empty', new Date(cutoff.getTime() - 2 * DAY)],
      ]),
    });
    const result = await s.retention.sweep(NOW);
    expect(s.store.answerRetentionCandidates).toHaveBeenCalledWith(
      cutoff,
      undefined,
      ANSWER_RETENTION_PAGE,
    );
    expect(s.store.clearAnswers.mock.calls.map(([eventId]) => eventId)).toEqual([
      'ended',
      'deleted',
      'unscheduled',
      'ended-empty',
    ]);
    expect(result).toEqual({
      job: ANSWER_RETENTION_JOB,
      acted: true,
      events: 3,
      rows: 9,
      more: false,
    });
    expect(s.queues.add).not.toHaveBeenCalled();
  });

  it('counts an event as ended only once its duration has passed', async () => {
    const cutoff = new Date(NOW.getTime() - DAY);
    // Started 30 minutes before the cut-off and runs an hour: still on at the cut-off.
    const s = sweeper({
      days: 1,
      candidates: [[{ eventId: 'running', closesAt: new Date(cutoff.getTime() - DAY) }]],
      ends: new Map([['running', new Date(cutoff.getTime() - 30 * 60_000)]]),
    });
    await s.retention.sweep(NOW);
    expect(s.store.clearAnswers).not.toHaveBeenCalled();
  });

  it('pages on the last candidate and hands the rest to another job at the page cap', async () => {
    const s = sweeper({
      days: 1,
      candidates: Array.from({ length: ANSWER_RETENTION_MAX_PAGES + 1 }, (_, n) =>
        candidatePage(n),
      ),
      ends: new Map(),
    });
    // Every candidate is an event weeks away, so nothing is cleared — and the
    // sweep still walks past them rather than reading the same page forever.
    s.events.factsFor.mockImplementation(async (eventId: string) => facts({ eventId }));
    const result = await s.retention.sweep(NOW);
    expect(s.store.answerRetentionCandidates).toHaveBeenCalledTimes(ANSWER_RETENTION_MAX_PAGES);
    expect(s.store.answerRetentionCandidates.mock.calls[1]?.[1]).toEqual(candidatePage(0).at(-1));
    expect(result).toMatchObject({ acted: false, more: true });
    expect(s.queues.add).toHaveBeenCalledWith(RSVP_QUEUE, ANSWER_RETENTION_JOB, { sweep: true });
  });
});
