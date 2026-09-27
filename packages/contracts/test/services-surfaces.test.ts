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

import { describe, expect, it } from 'vitest';

import {
  APPOINTMENT_STATUSES,
  SERVICE_LEAD_STATUSES,
  SERVICE_PROJECT_STATUSES,
  SERVICE_QUESTION_TYPES,
  SERVICES_CONSUMER_PATH_TEMPLATES,
  ServiceQuestionSchema,
  appointmentPath,
  canCancelAppointment,
  canHireServiceLead,
  canTransitionAppointment,
  canTransitionServiceLead,
  canTransitionServiceProject,
  groupAppointmentSlotsByDay,
  serviceAnswerFromInput,
  serviceAnswerText,
  serviceAnswerToInput,
  serviceFieldErrorsOf,
  serviceProjectActions,
  serviceProjectPath,
  validateServiceAnswers,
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
