/**
 * Request a Quote and appointments on the phone — the API layer, the paths and
 * the words (TASK-094f, `SVC-1`).
 *
 * What is proved here rather than on a device: that every read is parsed with
 * the contracts schema and turns a refusal into a value that keeps the
 * module's reason, that every path the seeded services copy carries has a
 * screen file (Expo Router's typed routes are not checked in CI — q687 — so a
 * moved file would break every email's app link silently), and that every
 * status and refusal the module can send is worded.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  APPOINTMENT_SLOT_REFUSALS,
  APPOINTMENT_STATUSES,
  SERVICES_CONSUMER_PATH_TEMPLATES,
  SERVICES_REJECT_REASONS,
  SERVICE_DELIVERY_REFUSALS,
  SERVICE_LEAD_STATUSES,
  SERVICE_PROJECT_STATUSES,
  SERVICE_PROJECT_TIMINGS,
  SERVICE_QUOTE_BADGES,
  appointmentPath,
  serviceProjectPath,
  type ServiceQuote,
} from '@jeiger/contracts';

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

import { ApiError } from '@/lib/api/client';
import { pathFromDeepLink } from '@/lib/deep-links';
import {
  appointmentOptions,
  myProject,
  myProjects,
  projectPhotos,
  questionnaire,
  sendProject,
  serviceCategoryOptions,
  serviceCities,
} from '@/lib/api/services';
import {
  APPOINTMENT_STATUS_LABEL,
  DELIVERY_REFUSAL_LABEL,
  LEAD_STATUS_LABEL,
  PROJECT_STATUS_LABEL,
  QUOTE_BADGE_LABEL,
  SLOT_REFUSAL_LABEL,
  TIMING_LABEL,
  budgetSentence,
  quotePriceSentence,
  serviceRefusalSentence,
} from '@/lib/services-copy';
import {
  businessBookPath,
  businessQuotePath,
  newProjectPath,
  projectScreenPath,
  readIdParam,
  readOutcomeParam,
} from '@/lib/services-routes';

const SITE = 'https://jeiger.com';
const APP = join(__dirname, '..', 'app');
const ID = (n: number): string => `9a444444-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Run the request through the schema the caller passed, as the real client does. */
function answering(payload: unknown): void {
  mockApi.mockImplementation(
    async (_request: unknown, schema: { '~standard': { validate: (v: unknown) => unknown } }) => {
      const result = (await schema['~standard'].validate(payload)) as {
        value?: unknown;
        issues?: unknown;
      };
      if (result.issues !== undefined) throw new Error('schema refused the fixture');
      return result.value;
    },
  );
}

function refusing(status: number, reason: string | undefined, message = 'No.'): void {
  mockApi.mockRejectedValue(
    new ApiError(status, {
      code: status === 403 ? 'forbidden' : status === 404 ? 'not_found' : 'conflict',
      message,
      fieldErrors: [],
      ...(reason === undefined ? {} : { details: { reason } }),
    }),
  );
}

/** One `LocationSchema` city row. */
const city = (id: string, name: string, centroid: unknown) => ({
  id,
  kind: 'city',
  parentId: null,
  countryCode: 'GB',
  name,
  slug: name.toLowerCase(),
  path: [],
  timezone: 'Europe/London',
  currency: 'GBP',
  centroid,
  supported: true,
});

beforeEach(() => {
  mockApi.mockReset();
});

describe('the reads', () => {
  it('parse a questionnaire and answer its questions, or none when there is none', async () => {
    answering({
      categoryId: ID(1),
      sourceCategoryId: ID(1),
      version: 2,
      questions: [{ key: 'rooms', type: 'number', label: 'Rooms', required: true }],
    });
    const questions = await questionnaire(ID(1));
    expect(questions.map((question) => question.key)).toEqual(['rooms']);
    expect(mockApi.mock.calls[0]?.[0]).toEqual({
      path: `/services/questionnaire?categoryId=${ID(1)}`,
    });

    refusing(404, 'not_found');
    expect(await questionnaire(ID(1))).toEqual([]);
  });

  it('keep the module’s reason on a refusal, and a 404 is a missing request', async () => {
    refusing(403, 'disabled', 'Request a quote is off here.');
    expect(await myProjects()).toEqual({
      refused: true,
      status: 403,
      reason: 'disabled',
      message: 'Request a quote is off here.',
    });
    refusing(404, 'not_found');
    expect(await myProject(ID(2))).toBeNull();
    refusing(503, undefined);
    expect(await appointmentOptions(ID(3))).toMatchObject({ refused: true, reason: undefined });
    mockApi.mockRejectedValue(
      new ApiError(500, { code: 'internal_error', message: 'x', fieldErrors: [] }),
    );
    await expect(myProject(ID(2))).rejects.toBeInstanceOf(ApiError);
  });

  it('ask for my requests by status, and the cities the picker offers', async () => {
    answering({ items: [], total: 0 });
    await myProjects('open');
    expect(mockApi.mock.calls[0]?.[0]).toEqual({
      path: '/me/service-projects?limit=50&status=open',
    });

    mockApi.mockResolvedValue({
      items: [
        city(ID(5), 'York', { latitude: 53.96, longitude: -1.08 }),
        city(ID(6), 'Nowhere', null),
        city(ID(7), 'Bath', { latitude: 51.38, longitude: -2.36 }),
      ],
      total: 3,
    });
    // A city with no centroid cannot be measured from; the rest by name.
    expect((await serviceCities()).map((entry) => entry.name)).toEqual(['Bath', 'York']);
    mockApi.mockRejectedValue(new Error('offline'));
    expect(await serviceCities()).toEqual([]);
  });

  it('offers the business kinds of job in tree order, and nothing on a failed read', async () => {
    mockApi.mockResolvedValue([
      { id: ID(11), name: 'Plumbing', parentId: null },
      { id: ID(12), name: 'Boilers', parentId: ID(11) },
      { id: ID(13), name: 'Decorating', parentId: null },
    ]);
    expect((await serviceCategoryOptions()).map((option) => [option.name, option.depth])).toEqual([
      ['Decorating', 0],
      ['Plumbing', 0],
      ['Boilers', 1],
    ]);
    expect(mockApi.mock.calls[0]?.[0]).toEqual({ path: '/taxonomy/categories?kind=business' });
    mockApi.mockRejectedValue(new Error('offline'));
    expect(await serviceCategoryOptions()).toEqual([]);
  });

  it('draws a photo’s narrowest rung, and an unknown flag as covered', async () => {
    mockApi.mockResolvedValue([
      {
        id: ID(21),
        status: 'ready',
        sensitive: false,
        variants: {
          large: { signedUrl: 'https://cdn/large' },
          thumb: { signedUrl: 'https://cdn/thumb' },
        },
      },
      { id: ID(22), status: 'pending', variants: {} },
    ]);
    expect(await projectPhotos(ID(20))).toEqual([
      { id: ID(21), url: 'https://cdn/thumb', sensitive: false },
      { id: ID(22), url: undefined, sensitive: true },
    ]);
    mockApi.mockRejectedValue(new Error('offline'));
    expect(await projectPhotos(ID(20))).toEqual([]);
  });
});

describe('the writes', () => {
  it('send names the businesses and Nearby Jobs, never more', async () => {
    mockApi.mockResolvedValue({});
    await sendProject(ID(30), [ID(31)], true);
    expect(mockApi.mock.calls[0]?.[0]).toEqual({
      method: 'POST',
      path: `/me/service-projects/${ID(30)}/send`,
      body: { businessIds: [ID(31)], nearbyOptIn: true },
    });
  });
});

describe('every path a message or a link carries lands on a screen file', () => {
  it('the seeded services copy’s two templates', () => {
    expect(SERVICES_CONSUMER_PATH_TEMPLATES).toEqual({
      project: '/projects/{{projectId}}',
      appointment: '/appointments/{{appointmentId}}',
    });
    expect(pathFromDeepLink(`jeiger:/${serviceProjectPath(ID(1))}`, SITE)).toBe(
      serviceProjectPath(ID(1)),
    );
    expect(pathFromDeepLink(`${SITE}${serviceProjectPath(ID(1))}`, SITE)).toBe(
      serviceProjectPath(ID(1)),
    );
    expect(existsSync(join(APP, 'projects', '[projectId]', 'index.tsx'))).toBe(true);
    expect(pathFromDeepLink(`jeiger:/${appointmentPath(ID(2))}`, SITE)).toBe(
      appointmentPath(ID(2)),
    );
    expect(existsSync(join(APP, 'appointments', '[appointmentId].tsx'))).toBe(true);
  });

  it('the web’s own paths, so a shared link opens the same screen here', () => {
    expect(businessQuotePath('ace-plumbing')).toBe('/biz/ace-plumbing/quote');
    expect(existsSync(join(APP, 'biz', '[slug]', 'quote.tsx'))).toBe(true);
    expect(businessBookPath('ace-plumbing')).toBe('/biz/ace-plumbing/book');
    expect(businessBookPath('ace-plumbing', ID(3))).toBe(`/biz/ace-plumbing/book?lead=${ID(3)}`);
    expect(existsSync(join(APP, 'biz', '[slug]', 'book.tsx'))).toBe(true);
    expect(newProjectPath()).toBe('/projects/new');
    expect(newProjectPath({ business: ID(4), category: ID(5) })).toBe(
      `/projects/new?business=${ID(4)}&category=${ID(5)}`,
    );
    // A literal route beside the dynamic one: `new` must not be read as a project id.
    expect(existsSync(join(APP, 'projects', 'new.tsx'))).toBe(true);
    expect(existsSync(join(APP, 'projects', '[projectId]', 'edit.tsx'))).toBe(true);
    expect(existsSync(join(APP, 'projects', 'index.tsx'))).toBe(true);
    expect(existsSync(join(APP, 'appointments', 'index.tsx'))).toBe(true);
    expect(pathFromDeepLink(`${SITE}${newProjectPath({ business: ID(4) })}`, SITE)).toBe(
      `/projects/new?business=${ID(4)}`,
    );
  });

  it('keeps only ids and outcomes from the closed list', () => {
    expect(readIdParam(ID(6))).toBe(ID(6));
    expect(readIdParam([ID(6), ID(7)])).toBe(ID(6));
    expect(readIdParam('new')).toBeUndefined();
    expect(readIdParam('')).toBeUndefined();
    expect(readOutcomeParam('sent')).toBe('sent');
    expect(readOutcomeParam('<b>pwned</b>')).toBeUndefined();
    expect(projectScreenPath(ID(8), { business: ID(9), done: 'saved' })).toBe(
      `/projects/${ID(8)}?business=${ID(9)}&done=saved`,
    );
    expect(projectScreenPath(ID(8))).toBe(`/projects/${ID(8)}`);
  });
});

describe('the words', () => {
  it('word every status, timing, badge and refusal the module can send (q459)', () => {
    for (const status of SERVICE_PROJECT_STATUSES)
      expect(PROJECT_STATUS_LABEL[status]).toBeTruthy();
    for (const status of SERVICE_LEAD_STATUSES) expect(LEAD_STATUS_LABEL[status]).toBeTruthy();
    for (const status of APPOINTMENT_STATUSES)
      expect(APPOINTMENT_STATUS_LABEL[status]).toBeTruthy();
    for (const timing of SERVICE_PROJECT_TIMINGS) expect(TIMING_LABEL[timing]).toBeTruthy();
    for (const badge of SERVICE_QUOTE_BADGES) expect(QUOTE_BADGE_LABEL[badge]).toBeTruthy();
    for (const reason of SERVICE_DELIVERY_REFUSALS)
      expect(DELIVERY_REFUSAL_LABEL[reason]).toBeTruthy();
    for (const reason of APPOINTMENT_SLOT_REFUSALS) expect(SLOT_REFUSAL_LABEL[reason]).toBeTruthy();
    // One sentence per reason, and the API's own words for anything else.
    for (const reason of [...SERVICES_REJECT_REASONS, 'service_unavailable']) {
      expect(serviceRefusalSentence(reason, 'API words')).not.toBe('API words');
    }
    expect(serviceRefusalSentence('quota', 'API words')).toBe('API words');
    expect(serviceRefusalSentence('toString', 'API words')).toBe('API words');
  });

  it('writes a price by its type and a budget without a float', () => {
    const quote = (overrides: Partial<ServiceQuote>): ServiceQuote => ({
      id: ID(40),
      leadId: ID(41),
      businessId: ID(42),
      priceType: 'fixed',
      amountMinor: 45_000,
      maxAmountMinor: null,
      currency: 'GBP',
      earliestStart: null,
      availabilityNote: null,
      message: 'Two coats.',
      revision: 1,
      validUntil: '2099-01-01T00:00:00.000Z',
      expired: false,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
      ...overrides,
    });
    expect(quotePriceSentence(quote({}))).toMatch(/450\.00/u);
    expect(quotePriceSentence(quote({ priceType: 'range', maxAmountMinor: 60_000 }))).toMatch(
      /450\.00 – .*600\.00/u,
    );
    expect(quotePriceSentence(quote({ priceType: 'hourly', amountMinor: 3_550 }))).toMatch(
      /35\.50 an hour$/u,
    );
    expect(quotePriceSentence(quote({ priceType: 'on_site', amountMinor: null }))).toBe(
      'Priced on site',
    );
    expect(budgetSentence(null)).toBe('Not given');
    expect(budgetSentence({ minMinor: 10_000, maxMinor: null, currency: 'GBP' })).toMatch(
      /^From .*100\.00$/u,
    );
    expect(budgetSentence({ minMinor: null, maxMinor: 25_050, currency: 'GBP' })).toMatch(
      /^Up to .*250\.50$/u,
    );
  });
});
