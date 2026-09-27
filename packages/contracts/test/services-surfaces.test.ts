/**
 * What a Request-a-Quote or appointment screen offers, and where its links
 * point (TASK-094c).
 *
 * As for the restaurant surfaces, every table is swept against the primitives
 * `ProjectService` and `AppointmentService` ask under their locks — the
 * transition tables — plus each service's own extra check, rather than against
 * a list written out by hand. And the answer conversion is proved against
 * `validateServiceAnswers` itself: a value the form converts must be one the
 * API accepts, and a value it cannot convert must reach the API as typed so the
 * API's sentence is the one shown.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  APPOINTMENT_STATUSES,
  SERVICE_DELIVERY_REFUSALS,
  SERVICE_LEAD_STATUSES,
  SERVICE_PROJECT_FIELD_FOR_PATH,
  SERVICE_PROJECT_STATUSES,
  SERVICE_QUESTION_TYPES,
  SERVICES_CONSUMER_PATH_TEMPLATES,
  ServiceProjectWriteSchema,
  ServiceQuestionSchema,
  appointmentPath,
  canCancelAppointment,
  canHireServiceLead,
  canTransitionAppointment,
  canTransitionServiceLead,
  canTransitionServiceProject,
  groupAppointmentSlotsByDay,
  localDateOf,
  serviceAnswerFromInput,
  serviceAnswerText,
  serviceAnswerToInput,
  serviceDeliveryRefusalsOf,
  serviceFieldErrorsOf,
  serviceProjectActions,
  serviceProjectControlOf,
  serviceProjectPath,
  serviceProjectRewriteOf,
  serviceProjectWriteOf,
  validateServiceAnswers,
  type ServiceProject,
  type ServiceProjectFormValues,
  type ServiceQuestion,
  type ServiceQuestionType,
} from '../src/index.js';

describe('the consumer paths', () => {
  it('are the template forms with a real id in them', () => {
    expect(serviceProjectPath('p-1')).toBe(
      SERVICES_CONSUMER_PATH_TEMPLATES.project.replace('{{projectId}}', 'p-1'),
    );
    expect(appointmentPath('a-1')).toBe(
      SERVICES_CONSUMER_PATH_TEMPLATES.appointment.replace('{{appointmentId}}', 'a-1'),
    );
  });

  it('encode what they are given, so an id cannot add a path segment', () => {
    expect(serviceProjectPath('a/b')).toBe('/projects/a%2Fb');
    expect(appointmentPath('a?b')).toBe('/appointments/a%3Fb');
  });
});

describe('serviceProjectActions', () => {
  it.each(SERVICE_PROJECT_STATUSES)('offers exactly what the service accepts for %s', (status) => {
    const actions = serviceProjectActions(status);
    // updateDraft: only a draft.
    expect(actions.includes('edit')).toBe(status === 'draft');
    // send: a draft opens, an open project may reach more businesses.
    expect(actions.includes('send')).toBe(status === 'draft' || status === 'open');
    // broadcast: its own check, open or hired.
    expect(actions.includes('broadcast')).toBe(status === 'open' || status === 'hired');
    // finish: the lifecycle table.
    expect(actions.includes('close')).toBe(canTransitionServiceProject(status, 'closed'));
    expect(actions.includes('cancel')).toBe(canTransitionServiceProject(status, 'cancelled'));
  });

  it('offers nothing on a finished project', () => {
    for (const status of ['closed', 'cancelled', 'expired'] as const) {
      expect(serviceProjectActions(status)).toEqual([]);
    }
  });
});

describe('canHireServiceLead', () => {
  it('is exactly ProjectService.hire’s three checks, for every combination', () => {
    for (const projectStatus of SERVICE_PROJECT_STATUSES) {
      for (const leadStatus of SERVICE_LEAD_STATUSES) {
        for (const quoteExpired of [true, false, null]) {
          expect(canHireServiceLead({ projectStatus, leadStatus, quoteExpired })).toBe(
            canTransitionServiceProject(projectStatus, 'hired') &&
              canTransitionServiceLead(leadStatus, 'won') &&
              quoteExpired !== true,
          );
        }
      }
    }
  });

  it('allows a lead with no quote — a price agreed in its thread', () => {
    expect(
      canHireServiceLead({ projectStatus: 'open', leadStatus: 'viewed', quoteExpired: null }),
    ).toBe(true);
    expect(
      canHireServiceLead({ projectStatus: 'draft', leadStatus: 'quoted', quoteExpired: false }),
    ).toBe(false);
  });
});

describe('canCancelAppointment', () => {
  it.each(APPOINTMENT_STATUSES)('is the transition table for %s', (status) => {
    expect(canCancelAppointment(status)).toBe(canTransitionAppointment(status, 'cancelled'));
  });
});

/* ----------------------------------------------------------------- answers */

function question(
  type: ServiceQuestionType,
  extra: Partial<ServiceQuestion> = {},
): ServiceQuestion {
  const choice = type === 'single_choice' || type === 'multi_choice';
  return ServiceQuestionSchema.parse({
    key: 'q',
    type,
    label: 'Question',
    required: true,
    ...(choice
      ? {
          options: [
            { key: 'small', label: 'Small' },
            { key: 'large', label: 'Large' },
          ],
        }
      : {}),
    ...extra,
  });
}

/** What a form control would hold for a good answer of each type. */
const GOOD_INPUT: Record<ServiceQuestionType, readonly string[]> = {
  single_choice: ['small'],
  multi_choice: ['small', 'large'],
  text: ['  a tap in the kitchen  '],
  number: ['3.5'],
  date: ['2026-10-01'],
  yes_no: ['no'],
};

describe('serviceAnswerFromInput', () => {
  it.each(SERVICE_QUESTION_TYPES)(
    'turns a good %s control into an answer the API accepts, and back',
    (type) => {
      const asked = question(type);
      const answer = serviceAnswerFromInput(asked, GOOD_INPUT[type]);
      const checked = validateServiceAnswers([asked], { q: answer });
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      // Reopened over the saved answer, the control starts where it was.
      expect(serviceAnswerFromInput(asked, serviceAnswerToInput(checked.answers['q']))).toEqual(
        checked.answers['q'],
      );
    },
  );

  it.each(SERVICE_QUESTION_TYPES)('reads an empty %s control as unanswered', (type) => {
    expect(serviceAnswerFromInput(question(type), [])).toBeUndefined();
    expect(serviceAnswerFromInput(question(type), ['   '])).toBeUndefined();
    const checked = validateServiceAnswers([question(type)], {});
    expect(checked.ok).toBe(false);
  });

  it('passes a value it cannot convert through as typed, so the API says what is wrong', () => {
    const number = question('number');
    expect(serviceAnswerFromInput(number, ['three'])).toBe('three');
    const checked = validateServiceAnswers([number], { q: 'three' });
    expect(checked.ok ? [] : checked.errors).toEqual([
      { field: 'answers.q', code: 'invalid_type', message: 'Enter a number.' },
    ]);
    const yesNo = question('yes_no');
    expect(serviceAnswerFromInput(yesNo, ['maybe'])).toBe('maybe');
    expect(validateServiceAnswers([yesNo], { q: 'maybe' }).ok).toBe(false);
  });

  it('keeps a negative and a decimal number, and never turns one into 0', () => {
    expect(serviceAnswerFromInput(question('number'), ['-2'])).toBe(-2);
    expect(serviceAnswerFromInput(question('number'), ['0.25'])).toBe(0.25);
    expect(serviceAnswerFromInput(question('number'), [''])).toBeUndefined();
  });
});

describe('serviceAnswerText', () => {
  const words = { yes: 'Yes', no: 'No', none: '—' };
  it('names options by label, yes/no in words, and an unanswered one as none', () => {
    expect(serviceAnswerText(question('single_choice'), 'large', words)).toBe('Large');
    expect(serviceAnswerText(question('multi_choice'), ['small', 'large'], words)).toBe(
      'Small, Large',
    );
    expect(serviceAnswerText(question('yes_no'), true, words)).toBe('Yes');
    expect(serviceAnswerText(question('number'), 4, words)).toBe('4');
    expect(serviceAnswerText(question('text'), undefined, words)).toBe('—');
  });
});

/* ---------------------------------------------------------------- refusals */

describe('serviceFieldErrorsOf', () => {
  it('reads an invalid_answers refusal, one error per question', () => {
    expect(
      serviceFieldErrorsOf(
        {
          errors: [
            { field: 'answers.size', code: 'required', message: '“Size” needs an answer.' },
            { field: 'answers.rooms', code: 'out_of_range', message: 'At most 9.' },
          ],
        },
        'Some answers need attention.',
      ),
    ).toEqual([
      { path: 'answers.size', code: 'required', message: '“Size” needs an answer.' },
      { path: 'answers.rooms', code: 'out_of_range', message: 'At most 9.' },
    ]);
  });

  it('reads a single field and a schema rejection’s issues', () => {
    expect(serviceFieldErrorsOf({ field: 'photoMediaIds' }, 'Not yours.')).toEqual([
      { path: 'photoMediaIds', code: 'invalid', message: 'Not yours.' },
    ]);
    expect(
      serviceFieldErrorsOf(
        { issues: [{ path: 'location.label', message: 'Too small' }] },
        'The project is not valid.',
      ),
    ).toEqual([{ path: 'location.label', code: 'invalid', message: 'Too small' }]);
  });

  it('ignores what it does not recognise rather than inventing an error', () => {
    expect(serviceFieldErrorsOf(undefined, 'x')).toEqual([]);
    expect(serviceFieldErrorsOf({ errors: 'nope', issues: [1, null] }, 'x')).toEqual([]);
  });
});

/* ------------------------------------------------------------------- slots */

describe('groupAppointmentSlotsByDay', () => {
  it('groups by the business’s local day, earliest first, whatever the input order', () => {
    // 23:30 UTC on 1 July is 00:30 on 2 July in London (BST).
    const days = groupAppointmentSlotsByDay(
      ['2026-07-02T08:00:00.000Z', '2026-07-01T23:30:00.000Z', '2026-07-01T09:00:00.000Z'],
      'Europe/London',
    );
    expect(days).toEqual([
      { date: '2026-07-01', slots: ['2026-07-01T09:00:00.000Z'] },
      { date: '2026-07-02', slots: ['2026-07-01T23:30:00.000Z', '2026-07-02T08:00:00.000Z'] },
    ]);
  });

  it('keeps a DST change day whole', () => {
    // 25 October 2026: London falls back from BST to GMT at 01:00 UTC. Local
    // 00:30 (BST), 01:30 (BST) and 23:30 (GMT) are all the 25th — a 25-hour day.
    const days = groupAppointmentSlotsByDay(
      ['2026-10-25T23:30:00.000Z', '2026-10-24T23:30:00.000Z', '2026-10-25T00:30:00.000Z'],
      'Europe/London',
    );
    expect(days).toEqual([
      {
        date: '2026-10-25',
        slots: ['2026-10-24T23:30:00.000Z', '2026-10-25T00:30:00.000Z', '2026-10-25T23:30:00.000Z'],
      },
    ]);
  });

  it('answers nothing for nothing', () => {
    expect(groupAppointmentSlotsByDay([], 'Europe/London')).toEqual([]);
  });
});

/*
 * TASK-094f: the phone draws the same picker, and Hermes has neither
 * `toSorted` nor a dependable `formatToParts` (P56, P88g, P94e). So the
 * grouping is run with both taken away, and must equal its answer with them —
 * computed through the engine's own `localDateOf` before they are removed.
 */
describe('groupAppointmentSlotsByDay on a runtime without formatToParts or toSorted', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const zones = ['UTC', 'Europe/London', 'America/Los_Angeles', 'Asia/Tokyo', 'Pacific/Chatham'];
  const slots = [
    '2026-10-25T23:30:00.000Z',
    '2026-03-29T00:30:00.000Z',
    '2026-10-25T01:30:00.000Z',
    '2026-06-15T23:30:00.000Z',
    '2026-12-31T12:00:00.000Z',
    '2026-10-24T23:30:00.000Z',
  ];

  it('groups the same slots into the same days, and those days are localDateOf’s', () => {
    const expected = zones.map((zone) => groupAppointmentSlotsByDay(slots, zone));
    for (const [index, zone] of zones.entries()) {
      for (const day of expected[index] ?? []) {
        for (const slot of day.slots) expect(localDateOf(zone, new Date(slot))).toBe(day.date);
      }
    }

    vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockImplementation(() => {
      throw new TypeError('formatToParts is not a function');
    });
    vi.spyOn(Array.prototype, 'toSorted').mockImplementation(() => {
      throw new TypeError('toSorted is not a function');
    });
    expect(zones.map((zone) => groupAppointmentSlotsByDay(slots, zone))).toEqual(expected);
  });

  it('falls back to the UTC date for a zone the runtime does not know', () => {
    expect(groupAppointmentSlotsByDay(['2026-07-01T23:30:00.000Z'], 'Not/AZone')).toEqual([
      { date: '2026-07-01', slots: ['2026-07-01T23:30:00.000Z'] },
    ]);
  });

  it('does not reorder the caller’s array', () => {
    const input = ['2026-07-02T08:00:00.000Z', '2026-07-01T09:00:00.000Z'];
    groupAppointmentSlotsByDay(input, 'UTC');
    expect(input).toEqual(['2026-07-02T08:00:00.000Z', '2026-07-01T09:00:00.000Z']);
  });
});

/* ------------------------------------------------ what a request form sends */

const CITY = { id: '11111111-1111-4111-8111-111111111111', latitude: 51.5072, longitude: -0.1276 };
const CATEGORY = '22222222-2222-4222-8222-222222222222';

function values(extra: Partial<ServiceProjectFormValues> = {}): ServiceProjectFormValues {
  return {
    categoryId: CATEGORY,
    title: '  Paint the hall  ',
    description: 'Two coats, white.',
    answers: {},
    timing: 'flexible',
    desiredDate: '',
    budgetMin: '',
    budgetMax: '',
    currency: 'gbp',
    cityId: CITY.id,
    locationLabel: ' Camden ',
    nearbyOptIn: false,
    ...extra,
  };
}

describe('serviceProjectWriteOf', () => {
  it('builds a body the API’s write schema accepts, with the city’s pin as the coordinates', () => {
    const questions = SERVICE_QUESTION_TYPES.map((type) =>
      question(type, { key: `k_${type}`, required: true }),
    );
    const answers = Object.fromEntries(
      SERVICE_QUESTION_TYPES.map((type) => [`k_${type}`, GOOD_INPUT[type]]),
    );
    const body = serviceProjectWriteOf(
      values({ answers, budgetMin: '100', budgetMax: '250.50', nearbyOptIn: true }),
      questions,
      [CITY],
      [],
    );
    const parsed = ServiceProjectWriteSchema.parse(body);
    expect(parsed.title).toBe('Paint the hall');
    expect(parsed.location).toEqual({
      coordinates: { latitude: CITY.latitude, longitude: CITY.longitude },
      label: 'Camden',
    });
    expect(parsed.budget).toEqual({ minMinor: 10_000, maxMinor: 25_050, currency: 'GBP' });
    expect(parsed.nearbyOptIn).toBe(true);
    expect(validateServiceAnswers(questions, parsed.answers).ok).toBe(true);
  });

  it('refuses on the city control when no city is chosen, never at Null Island', () => {
    const body = serviceProjectWriteOf(values({ cityId: '' }), [], [CITY], []);
    const parsed = ServiceProjectWriteSchema.safeParse(body);
    expect(parsed.success).toBe(false);
    const paths = (parsed.error?.issues ?? []).map((issue) =>
      serviceProjectControlOf(issue.path.join('.')),
    );
    expect(paths).toContain('cityId');
  });

  it('turns an amount it cannot convert into a refusal on that control, not a dropped budget', () => {
    const body = serviceProjectWriteOf(values({ budgetMax: '12,345.678' }), [], [CITY], []);
    expect(body['budget']).toEqual({ minMinor: null, maxMinor: -1, currency: 'GBP' });
    const parsed = ServiceProjectWriteSchema.safeParse(body);
    expect(parsed.success).toBe(false);
    expect(
      (parsed.error?.issues ?? []).map((issue) => serviceProjectControlOf(issue.path.join('.'))),
    ).toContain('budgetMax');
  });

  it('sends a date only with on_date, and an unknown timing as flexible', () => {
    expect(
      serviceProjectWriteOf(values({ timing: 'on_date', desiredDate: '2026-11-02' }), [], [], []),
    ).toMatchObject({ timing: 'on_date', desiredDate: '2026-11-02' });
    expect(
      serviceProjectWriteOf(values({ timing: 'asap', desiredDate: '2026-11-02' }), [], [], []),
    ).toMatchObject({ timing: 'asap', desiredDate: null });
    expect(serviceProjectWriteOf(values({ timing: 'someday' }), [], [], [])).toMatchObject({
      timing: 'flexible',
    });
  });

  it('leaves an unanswered question out and passes an unconvertible one through as typed', () => {
    const asked = [question('number', { key: 'rooms' }), question('text', { key: 'notes' })];
    const body = serviceProjectWriteOf(
      values({ answers: { rooms: ['three'], notes: ['  '] } }),
      asked,
      [CITY],
      [],
    );
    expect(body['answers']).toEqual({ rooms: 'three' });
  });

  it('reads answers only for the questions it was given', () => {
    const body = serviceProjectWriteOf(
      values({ answers: { injected: ['x'] } }),
      [question('text', { key: 'notes', required: false })],
      [CITY],
      [],
    );
    expect(body['answers']).toEqual({});
  });
});

describe('serviceProjectRewriteOf', () => {
  it('sends a stored project back whole with only the photo list changed', () => {
    const photo = '33333333-3333-4333-8333-333333333333';
    const project = {
      id: '44444444-4444-4444-8444-444444444444',
      categoryId: CATEGORY,
      status: 'draft',
      title: 'Paint the hall',
      description: 'Two coats.',
      timing: 'on_date',
      desiredDate: '2026-11-02',
      budget: { minMinor: null, maxMinor: 5000, currency: 'GBP' },
      locationLabel: 'Camden',
      answers: { rooms: 2 },
      questions: [],
      photoMediaIds: [],
      coordinates: { latitude: 51.51, longitude: -0.13 },
      nearbyOptIn: true,
      hiredLeadId: null,
      openedAt: null,
      expiresAt: null,
      closedAt: null,
      leadCount: 0,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    } as const satisfies ServiceProject;
    const body = ServiceProjectWriteSchema.parse(serviceProjectRewriteOf(project, [photo]));
    expect(body.photoMediaIds).toEqual([photo]);
    expect(body.location.label).toBe('Camden');
    expect(body.answers).toEqual({ rooms: 2 });
  });
});

describe('SERVICE_PROJECT_FIELD_FOR_PATH', () => {
  it('names only controls the form values have', () => {
    const controls = new Set(Object.keys(values()));
    for (const control of Object.values(SERVICE_PROJECT_FIELD_FOR_PATH)) {
      expect(controls.has(control)).toBe(true);
    }
    expect(serviceProjectControlOf('title')).toBe('title');
    expect(serviceProjectControlOf('answers.rooms')).toBe('answers.rooms');
  });
});

describe('serviceDeliveryRefusalsOf', () => {
  it('reads each business and a reason from the closed list, and drops the rest', () => {
    const id = '55555555-5555-4555-8555-555555555555';
    expect(
      serviceDeliveryRefusalsOf({
        refused: [
          { businessId: id, reason: 'not_accepting' },
          { businessId: id, reason: 'made_up' },
          { businessId: 7, reason: 'not_found' },
          'garbage',
          null,
        ],
      }),
    ).toEqual([{ businessId: id, reason: 'not_accepting' }]);
    for (const reason of SERVICE_DELIVERY_REFUSALS) {
      expect(serviceDeliveryRefusalsOf({ refused: [{ businessId: id, reason }] })).toHaveLength(1);
    }
    expect(serviceDeliveryRefusalsOf(undefined)).toEqual([]);
    expect(serviceDeliveryRefusalsOf({ refused: 'x' })).toEqual([]);
  });
});
