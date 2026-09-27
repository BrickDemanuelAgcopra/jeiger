/**
 * TASK-094c · Request a Quote and appointments on the web (`SVC-1`).
 *
 * - The project form's reader and its control names agree: every question type
 *   is read back into an answer the API's own `validateServiceAnswers`
 *   accepts, the coordinates come from the city list and never from the
 *   browser, and a budget is converted to minor units without a float.
 * - A question's `answers.<key>` refusal is drawn **on that question**.
 * - A send's refusals ride the redirect as ids and closed reasons only.
 * - The redirect outcomes are closed lists.
 * - Every refusal, delivery reason, slot reason and status the pages draw has
 *   copy in both languages.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APPOINTMENT_SLOT_REFUSALS,
  APPOINTMENT_STATUSES,
  SERVICE_DELIVERY_REFUSALS,
  SERVICE_LEAD_STATUSES,
  SERVICE_PROJECT_STATUSES,
  SERVICE_PROJECT_TIMINGS,
  SERVICE_QUOTE_BADGES,
  SERVICES_REJECT_REASONS,
  ServiceProjectWriteSchema,
  ServiceQuestionSchema,
  validateServiceAnswers,
  type ServiceProject,
  type ServiceQuestion,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const saveProject = vi.fn();

vi.mock('@/actions/services.actions', () => ({
  saveProject: (...args: unknown[]) => saveProject(...args),
  suggestCategory: vi.fn(),
  setProjectPhotos: vi.fn(),
  sendProject: vi.fn(),
  hireLead: vi.fn(),
  closeProject: vi.fn(),
  cancelProject: vi.fn(),
  broadcastUpdate: vi.fn(),
  requestAppointment: vi.fn(),
  cancelAppointment: vi.fn(),
}));

const { ProjectForm } = await import('@/components/services/project-form');
import {
  APPOINTMENT_OUTCOMES,
  PROJECT_OUTCOMES,
  SERVICE_SURFACE_REFUSALS,
  answerControlName,
  appointmentOutcomeParam,
  businessBookPath,
  businessQuotePath,
  cityOfProject,
  newProjectPath,
  projectOutcomeParam,
  projectWriteFromForm,
  projectWriteOf,
  refusedDeliveriesOf,
  refusedParamOf,
  serviceRefusalKey,
} from '@/lib/services-view';

afterEach(() => {
  cleanup();
  saveProject.mockReset();
});

const CATEGORY = '11111111-1111-4111-8111-111111111111';
const CITY = { id: '22222222-2222-4222-8222-222222222222', latitude: 51.5074, longitude: -0.1278 };
const BUSINESS = '33333333-3333-4333-8333-333333333333';

const QUESTIONS: ServiceQuestion[] = [
  {
    key: 'size',
    type: 'single_choice',
    label: 'Size',
    required: true,
    options: [
      { key: 'small', label: 'Small' },
      { key: 'large', label: 'Large' },
    ],
  },
  {
    key: 'rooms',
    type: 'multi_choice',
    label: 'Rooms',
    required: false,
    options: [
      { key: 'kitchen', label: 'Kitchen' },
      { key: 'bath', label: 'Bathroom' },
    ],
  },
  { key: 'notes', type: 'text', label: 'Notes', required: false, maxLength: 200 },
  { key: 'count', type: 'number', label: 'How many', required: true, min: 1, max: 9 },
  { key: 'by', type: 'date', label: 'By when', required: false },
  { key: 'parking', type: 'yes_no', label: 'Parking?', required: true },
].map((question) => ServiceQuestionSchema.parse(question));

function formOf(entries: readonly (readonly [string, string])[]): FormData {
  const form = new FormData();
  for (const [key, value] of entries) form.append(key, value);
  return form;
}

const GOOD: readonly (readonly [string, string])[] = [
  ['categoryId', CATEGORY],
  ['title', 'Fix a tap'],
  ['description', 'It drips all night.'],
  [answerControlName('size'), 'small'],
  [answerControlName('rooms'), 'kitchen'],
  [answerControlName('rooms'), 'bath'],
  [answerControlName('notes'), ''],
  [answerControlName('count'), '2'],
  [answerControlName('parking'), 'yes'],
  ['timing', 'on_date'],
  ['desiredDate', '2026-10-01'],
  ['budgetMin', '80'],
  ['budgetMax', '150.50'],
  ['currency', 'gbp'],
  ['cityId', CITY.id],
  ['locationLabel', 'Camden, NW1'],
  ['nearbyOptIn', 'on'],
];

describe('projectWriteFromForm', () => {
  it('reads a whole form into a body the API schema and its answer check accept', () => {
    const body = projectWriteFromForm(formOf(GOOD), QUESTIONS, [CITY], []);
    const parsed = ServiceProjectWriteSchema.safeParse(body);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.answers).toEqual({
      size: 'small',
      rooms: ['kitchen', 'bath'],
      count: 2,
      parking: true,
    });
    expect(validateServiceAnswers(QUESTIONS, parsed.data.answers).ok).toBe(true);
    // Money without a float: 150.50 is 15050 minor units, the code upper-cased.
    expect(parsed.data.budget).toEqual({ minMinor: 8000, maxMinor: 15_050, currency: 'GBP' });
    expect(parsed.data.location).toEqual({
      coordinates: { latitude: CITY.latitude, longitude: CITY.longitude },
      label: 'Camden, NW1',
    });
    expect(parsed.data.desiredDate).toBe('2026-10-01');
    expect(parsed.data.nearbyOptIn).toBe(true);
  });

  it('takes the coordinates from the city list, never from the browser', () => {
    const body = projectWriteFromForm(
      formOf([
        ...GOOD.filter(([key]) => key !== 'cityId'),
        ['cityId', 'not-a-listed-city'],
        ['latitude', '1'],
      ]),
      QUESTIONS,
      [CITY],
      [],
    );
    const parsed = ServiceProjectWriteSchema.safeParse(body);
    expect(parsed.success).toBe(false);
    expect(
      parsed.error?.issues.some((issue) => issue.path.join('.').startsWith('location.coordinates')),
    ).toBe(true);
  });

  it('drops the date unless the timing asks for one, and reads an unknown timing as flexible', () => {
    const flexible = projectWriteFromForm(
      formOf([...GOOD.filter(([key]) => key !== 'timing'), ['timing', 'tomorrow-ish']]),
      QUESTIONS,
      [CITY],
      [],
    );
    expect(flexible['timing']).toBe('flexible');
    expect(flexible['desiredDate']).toBeNull();
    expect(SERVICE_PROJECT_TIMINGS).toContain(flexible['timing']);
  });

  it('refuses a budget it cannot convert on its field rather than dropping it', () => {
    const body = projectWriteFromForm(
      formOf([...GOOD.filter(([key]) => key !== 'budgetMax'), ['budgetMax', '12,345.678']]),
      QUESTIONS,
      [CITY],
      [],
    );
    expect((body['budget'] as { maxMinor: number }).maxMinor).toBe(-1);
    expect(ServiceProjectWriteSchema.safeParse(body).success).toBe(false);
    const none = projectWriteFromForm(
      formOf(GOOD.filter(([key]) => key !== 'budgetMin' && key !== 'budgetMax')),
      QUESTIONS,
      [CITY],
      [],
    );
    expect(none['budget']).toBeNull();
  });

  it('keeps the photos it is given, and projectWriteOf rewrites a saved draft whole', () => {
    const photo = '44444444-4444-4444-8444-444444444444';
    expect(projectWriteFromForm(formOf(GOOD), QUESTIONS, [CITY], [photo])['photoMediaIds']).toEqual(
      [photo],
    );
    const body = projectWriteFromForm(formOf(GOOD), QUESTIONS, [CITY], []);
    const parsed = ServiceProjectWriteSchema.parse(body);
    const saved = {
      ...parsed,
      id: '55555555-5555-4555-8555-555555555555',
      coordinates: parsed.location.coordinates,
      locationLabel: parsed.location.label,
    } as unknown as ServiceProject;
    const rewritten = ServiceProjectWriteSchema.safeParse(projectWriteOf(saved, [photo]));
    expect(rewritten.success).toBe(true);
    expect(rewritten.data?.photoMediaIds).toEqual([photo]);
    expect(cityOfProject([CITY], { coordinates: { latitude: 51.507, longitude: -0.128 } })).toBe(
      CITY.id,
    );
  });
});

describe('paths and outcomes', () => {
  it('builds the entry points from ids and slugs only', () => {
    expect(newProjectPath()).toBe('/projects/new');
    expect(newProjectPath({ business: BUSINESS, category: CATEGORY })).toBe(
      `/projects/new?business=${BUSINESS}&category=${CATEGORY}`,
    );
    expect(businessQuotePath('joes plumbing')).toBe('/biz/joes%20plumbing/quote');
    expect(businessBookPath('joe', CATEGORY)).toBe(`/biz/joe/book?lead=${CATEGORY}`);
  });

  it('carries a send’s refusals as ids and closed reasons, and drops anything else', () => {
    const refused = [
      { businessId: BUSINESS, reason: 'not_accepting' as const },
      { businessId: CATEGORY, reason: 'own_business' as const },
    ];
    expect(refusedDeliveriesOf(refusedParamOf(refused))).toEqual(refused);
    expect(refusedDeliveriesOf(`${BUSINESS}.<script>,not-an-id.not_found,${BUSINESS}`)).toEqual([]);
    expect(refusedDeliveriesOf(['x'])).toEqual([]);
  });

  it('accepts only the closed outcome lists', () => {
    for (const outcome of PROJECT_OUTCOMES) expect(projectOutcomeParam(outcome)).toBe(outcome);
    for (const outcome of APPOINTMENT_OUTCOMES)
      expect(appointmentOutcomeParam(outcome)).toBe(outcome);
    expect(projectOutcomeParam('Hacked!')).toBeUndefined();
    expect(appointmentOutcomeParam(['requested'])).toBeUndefined();
  });
});

describe('the copy', () => {
  function at(messages: unknown, path: string): unknown {
    return path
      .split('.')
      .reduce<unknown>(
        (node, key) => (node as Record<string, unknown> | undefined)?.[key],
        messages,
      );
  }

  it.each([
    ['en', en],
    ['es', es],
  ])('%s words every refusal, reason, status and badge the pages draw', (_, messages) => {
    const keys = [
      ...[...SERVICE_SURFACE_REFUSALS].map((code) => serviceRefusalKey(code) ?? `missing.${code}`),
      ...SERVICE_DELIVERY_REFUSALS.map((reason) => `services.delivery.${reason}`),
      ...APPOINTMENT_SLOT_REFUSALS.map((reason) => `services.slots.${reason}`),
      ...SERVICE_PROJECT_STATUSES.map((status) => `services.statuses.${status}`),
      ...SERVICE_LEAD_STATUSES.map((status) => `services.project.leads.statuses.${status}`),
      ...APPOINTMENT_STATUSES.map((status) => `services.appointments.statuses.${status}`),
      ...SERVICE_QUOTE_BADGES.map((badge) => `services.project.quotes.badges.${badge}`),
      ...SERVICE_PROJECT_TIMINGS.map((timing) => `services.form.timings.${timing}`),
      ...PROJECT_OUTCOMES.map((outcome) => `services.project.outcomes.${outcome}`),
      ...APPOINTMENT_OUTCOMES.map((outcome) => `services.appointments.outcomes.${outcome}`),
    ];
    for (const key of keys) expect(typeof at(messages, key), key).toBe('string');
  });

  it('has a sentence for every reason the module refuses with, and keeps the API’s for the rest', () => {
    for (const reason of SERVICES_REJECT_REASONS) expect(serviceRefusalKey(reason)).toBeDefined();
    expect(serviceRefusalKey('something_new')).toBeUndefined();
    expect(serviceRefusalKey(undefined)).toBeUndefined();
  });
});

describe('ProjectForm', () => {
  function draw(): void {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ProjectForm
          csrf="csrf"
          categoryId={CATEGORY}
          categoryName="Plumbing"
          questions={QUESTIONS}
          cities={[{ id: CITY.id, name: 'London', currency: 'GBP' }]}
          business={BUSINESS}
        />
      </NextIntlClientProvider>,
    );
  }

  it('draws each question by its type, under the control name the reader reads', () => {
    draw();
    const form = screen.getByTestId('project-form') as HTMLFormElement;
    for (const question of QUESTIONS) {
      expect(
        form.querySelector(`[name="${answerControlName(question.key)}"]`),
        question.key,
      ).not.toBeNull();
    }
    expect(
      form.querySelectorAll(`[name="${answerControlName('rooms')}"][type="checkbox"]`),
    ).toHaveLength(2);
    expect(
      form.querySelectorAll(`[name="${answerControlName('parking')}"][type="radio"]`),
    ).toHaveLength(2);
    // The listing it started from rides through to the draft.
    expect((form.querySelector('[name="business"]') as HTMLInputElement).value).toBe(BUSINESS);
  });

  it('draws an answers.<key> refusal on its question and keeps what was typed', async () => {
    saveProject.mockResolvedValue({
      ok: false,
      message: 'Some answers need attention.',
      code: 'invalid_answers',
      fieldErrors: [{ path: 'answers.count', code: 'out_of_range', message: 'At most 9.' }],
    });
    draw();
    fireEvent.change(screen.getByTestId('project-title'), { target: { value: 'Fix a tap' } });
    fireEvent.change(screen.getByTestId('project-city'), { target: { value: CITY.id } });
    fireEvent.submit(screen.getByTestId('project-form'));
    await waitFor(() =>
      expect(screen.getByTestId('answer-error-count').textContent).toBe('At most 9.'),
    );
    const count = screen.getByLabelText(/How many/u);
    expect(count.getAttribute('aria-invalid')).toBe('true');
    expect(count.getAttribute('aria-describedby')).toBe(
      screen.getByTestId('answer-error-count').id,
    );
    expect((screen.getByTestId('project-title') as HTMLInputElement).value).toBe('Fix a tap');
    // The label defaults to the chosen city's name.
    expect((screen.getByTestId('project-location-label') as HTMLInputElement).value).toBe('London');
  });
});
