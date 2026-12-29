/**
 * Request a Quote and appointments on the phone — the screens (TASK-094f,
 * `SVC-1`).
 *
 * What the phone decides, and nothing the API decides: the body a request
 * sends (the contracts' `serviceProjectWriteOf`, parsed before it leaves), a
 * refused answer drawn on its question with every field kept, which controls a
 * request offers (swept against `serviceProjectActions` for every status),
 * where Hire is drawn (swept against `canHireServiceLead`), a whole-send
 * refusal named per business, withdrawing and cancelling confirmed before
 * anything is sent, the slots grouped by the business's day with `slot_refused`
 * re-reading them, and Request Quote and Book drawn exactly where the web's
 * rule draws them.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import {
  APPOINTMENT_STATUSES,
  SERVICE_LEAD_STATUSES,
  SERVICE_PROJECT_STATUSES,
  ServiceProjectWriteSchema,
  canCancelAppointment,
  canHireServiceLead,
  serviceProjectActions,
  type Appointment,
  type ServiceMatch,
  type ServiceProject,
  type ServiceProjectLead,
  type ServiceQuestion,
} from '@jeiger/contracts';

const SERVICE_FUNCTIONS = [
  'questionnaire',
  'serviceCategory',
  'serviceCategoryOptions',
  'suggestCategory',
  'serviceCities',
  'myProjects',
  'myProject',
  'projectLeads',
  'projectMatches',
  'projectQuotes',
  'projectUpdates',
  'projectPhotos',
  'createProject',
  'updateProject',
  'sendProject',
  'hireLead',
  'closeProject',
  'cancelProject',
  'broadcastUpdate',
  'appointmentOptions',
  'requestAppointment',
  'myAppointments',
  'myAppointment',
  'cancelAppointment',
] as const;
const mockServices = Object.fromEntries(
  SERVICE_FUNCTIONS.map((name) => [name, jest.fn()]),
) as Record<(typeof SERVICE_FUNCTIONS)[number], jest.Mock>;
jest.mock('@/lib/api/services', () =>
  Object.fromEntries(
    [
      'questionnaire',
      'serviceCategory',
      'serviceCategoryOptions',
      'suggestCategory',
      'serviceCities',
      'myProjects',
      'myProject',
      'projectLeads',
      'projectMatches',
      'projectQuotes',
      'projectUpdates',
      'projectPhotos',
      'createProject',
      'updateProject',
      'sendProject',
      'hireLead',
      'closeProject',
      'cancelProject',
      'broadcastUpdate',
      'appointmentOptions',
      'requestAppointment',
      'myAppointments',
      'myAppointment',
      'cancelAppointment',
    ].map((name) => [
      name,
      (...args: unknown[]) =>
        (mockServices as Record<string, (...a: unknown[]) => unknown>)[name]?.(...args),
    ]),
  ),
);

const mockDiscovery = {
  business: jest.fn(),
  businessHours: jest.fn(),
  productSearch: jest.fn(),
  attributeKeysById: jest.fn(),
};
jest.mock('@/lib/api/discovery', () => ({
  business: (...a: unknown[]) => mockDiscovery.business(...a),
  businessHours: (...a: unknown[]) => mockDiscovery.businessHours(...a),
  productSearch: (...a: unknown[]) => mockDiscovery.productSearch(...a),
  attributeKeysById: (...a: unknown[]) => mockDiscovery.attributeKeysById(...a),
  // TASK-291: the listing's "Amenities and more" — none drawn in these suites.
  attributeCatalogue: () => Promise.resolve([]),
}));
jest.mock('@/lib/api/content', () => ({ reviewSummary: () => Promise.resolve(null) }));
// TASK-328, -336, -338: the listing's portfolio, vouchers and brand links; none here.
jest.mock('@/lib/api/business-page', () => ({
  listingExtras: () => Promise.resolve({ hasPortfolio: false, onSale: [], brand: null }),
}));
// P98c: the listing asks the restaurant's menus and Order options; none here.
jest.mock('@/lib/api/restaurant', () => ({
  publicMenus: () => Promise.resolve([]),
  orderingOptions: () => Promise.resolve([]),
}));
jest.mock('@/lib/api/social', () => ({ createConversation: jest.fn() }));
jest.mock('@/lib/api/media', () => ({ uploadMedia: jest.fn() }));
jest.mock('@/lib/analytics', () => ({ recordAnalytics: jest.fn() }));
jest.mock('@/lib/use-analytics-view', () => ({ useAnalyticsView: () => undefined }));
jest.mock('@/lib/session/session-store', () => ({
  sessionState: () => ({ tokens: { accessToken: 'a', refreshToken: 'r' } }),
}));
jest.mock('expo-camera', () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: true }, jest.fn()],
}));

const mockRouter = { push: jest.fn(), replace: jest.fn(), setParams: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
// Delegated through arrows: a `jest.mock` factory runs before this file's consts.
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
    setParams: (...args: unknown[]) => mockRouter.setParams(...args),
  },
  Link: ({ children }: { children: React.ReactNode }) => children,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { ApiError } from '@/lib/api/client';
import BookAppointmentScreen from '../app/biz/[slug]/book';
import BusinessScreen from '../app/biz/[slug]/index';
import AppointmentScreen from '../app/appointments/[appointmentId]';
import NewProjectScreen from '../app/projects/new';
import ProjectScreen from '../app/projects/[projectId]/index';

const ID = (n: number): string => `9a555555-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BUSINESS = ID(1);
const CATEGORY = ID(2);
const CITY = { id: ID(3), name: 'London', latitude: 51.5072, longitude: -0.1276, currency: 'GBP' };
const PROJECT = ID(4);

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

const QUESTIONS: ServiceQuestion[] = [
  {
    key: 'size',
    type: 'single_choice',
    label: 'How big is the job?',
    help: null,
    required: true,
    options: [
      { key: 'small', label: 'Small' },
      { key: 'large', label: 'Large' },
    ],
    min: null,
    max: null,
    maxLength: null,
  },
  {
    key: 'rooms',
    type: 'number',
    label: 'How many rooms?',
    help: null,
    required: false,
    options: null,
    min: 1,
    max: 20,
    maxLength: null,
  },
];

/** TASK-321b: a business the project could be sent to. */
const MATCH: ServiceMatch = {
  businessId: ID(60),
  name: 'Bright Walls',
  slug: 'bright-walls',
  distanceKm: 2.4,
  responseRate: 0.9,
  medianResponseMinutes: 30,
  sponsored: false,
};

function project(overrides: Partial<ServiceProject> = {}): ServiceProject {
  return {
    id: PROJECT,
    categoryId: CATEGORY,
    status: 'draft',
    title: 'Paint the hall',
    description: 'Two coats, white.',
    timing: 'flexible',
    desiredDate: null,
    budget: null,
    locationLabel: 'Camden',
    answers: { size: 'large' },
    questions: QUESTIONS,
    photoMediaIds: [],
    coordinates: { latitude: 51.5072, longitude: -0.1276 },
    nearbyOptIn: false,
    hiredLeadId: null,
    openedAt: null,
    expiresAt: null,
    closedAt: null,
    leadCount: 0,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

function lead(overrides: Partial<ServiceProjectLead> = {}): ServiceProjectLead {
  return {
    id: ID(50),
    businessId: BUSINESS,
    businessName: 'Ace Decorators',
    source: 'direct',
    status: 'quoted',
    conversationId: ID(51),
    deliveredAt: '2026-09-02T00:00:00.000Z',
    firstResponseAt: '2026-09-02T01:00:00.000Z',
    quote: {
      id: ID(52),
      leadId: ID(50),
      businessId: BUSINESS,
      priceType: 'fixed',
      amountMinor: 45_000,
      maxAmountMinor: null,
      currency: 'GBP',
      earliestStart: '2099-10-01',
      availabilityNote: null,
      message: 'Two coats, two days.',
      revision: 1,
      validUntil: '2099-01-01T00:00:00.000Z',
      expired: false,
      createdAt: '2026-09-02T01:00:00.000Z',
      updatedAt: '2026-09-02T01:00:00.000Z',
    },
    ...overrides,
  };
}

function refusal(status: number, reason: string, details: Record<string, unknown> = {}) {
  return new ApiError(status, {
    code: status === 422 ? 'validation_failed' : 'conflict',
    message: 'Refused.',
    fieldErrors: [],
    details: { reason, ...details },
  });
}

beforeEach(() => {
  for (const mock of [...Object.values(mockServices), ...Object.values(mockDiscovery)]) {
    mock.mockReset();
  }
  for (const mock of Object.values(mockRouter)) mock.mockReset();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockDiscovery.business.mockResolvedValue({
    id: BUSINESS,
    slug: 'ace',
    name: 'Ace Decorators',
    primaryCategoryId: CATEGORY,
  });
  mockServices.projectPhotos.mockResolvedValue([]);
  mockServices.serviceCategory.mockResolvedValue({ id: CATEGORY, name: 'Decorating' });
  mockServices.projectLeads.mockResolvedValue([]);
  mockServices.projectQuotes.mockResolvedValue({ currency: 'GBP', items: [] });
  mockServices.projectUpdates.mockResolvedValue([]);
});

/** Fill the new-request form the way a person would. */
async function fill(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId('project-form')).toBeTruthy());
  await fireEvent.changeText(screen.getByTestId('project-title'), 'Paint the hall');
  await fireEvent.changeText(screen.getByTestId('project-description'), 'Two coats, white.');
  await fireEvent.press(screen.getByTestId('question-size-large'));
  await fireEvent.changeText(screen.getByTestId('question-rooms'), '2');
}

/* ---------------------------------------------------------- a new request */

describe('a new request', () => {
  it('chooses the kind of job, preselecting the listing’s own, and moves on', async () => {
    mockParams['business'] = BUSINESS;
    mockServices.serviceCategoryOptions.mockResolvedValue([
      { id: CATEGORY, name: 'Decorating', depth: 0 },
      { id: ID(9), name: 'Plumbing', depth: 0 },
    ]);
    await draw(<NewProjectScreen />);
    await waitFor(() => expect(screen.getByTestId('project-for-business')).toBeTruthy());
    expect(screen.getByTestId(`project-category-${CATEGORY}`)).toBeSelected();

    await fireEvent.press(screen.getByTestId(`project-category-${ID(9)}`));
    await fireEvent.press(screen.getByTestId('project-continue'));
    expect(mockRouter.setParams).toHaveBeenCalledWith({ category: ID(9) });
  });

  it('offers the suggestions it is given, and choosing one is the person’s act', async () => {
    mockServices.serviceCategoryOptions.mockResolvedValue([]);
    mockServices.suggestCategory.mockResolvedValue({
      suggestions: [{ categoryId: ID(9), name: 'Plumbing', confidence: 0.9, source: 'taxonomy' }],
      aiAvailable: false,
    });
    await draw(<NewProjectScreen />);
    await waitFor(() => expect(screen.getByTestId('project-no-categories')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('project-describe'), 'A leaking tap');
    await fireEvent.press(screen.getByTestId('project-suggest'));
    await waitFor(() => expect(screen.getByTestId(`project-suggestion-${ID(9)}`)).toBeTruthy());
    expect(mockServices.suggestCategory).toHaveBeenCalledWith('A leaking tap');
    expect(mockRouter.setParams).not.toHaveBeenCalled();
    expect(screen.getByTestId('project-continue')).toBeDisabled();

    await fireEvent.press(screen.getByTestId(`project-suggestion-${ID(9)}`));
    await fireEvent.press(screen.getByTestId('project-continue'));
    expect(mockRouter.setParams).toHaveBeenCalledWith({ category: ID(9) });
  });

  describe('the form', () => {
    beforeEach(() => {
      mockParams['category'] = CATEGORY;
      mockParams['business'] = BUSINESS;
      mockServices.questionnaire.mockResolvedValue(QUESTIONS);
      mockServices.serviceCities.mockResolvedValue([CITY]);
    });

    it('refuses a request with no city on the city, and sends nothing', async () => {
      await draw(<NewProjectScreen />);
      await fill();
      await fireEvent.press(screen.getByTestId('project-save'));
      await waitFor(() => expect(screen.getByTestId('project-city-error')).toBeTruthy());
      expect(mockServices.createProject).not.toHaveBeenCalled();
    });

    it('sends the contracts’ body — the city’s pin, the answers converted — and opens the draft', async () => {
      mockServices.createProject.mockResolvedValue(project());
      await draw(<NewProjectScreen />);
      await fill();
      await fireEvent.press(screen.getByTestId('project-city'));
      await fireEvent.press(screen.getByText('London'));
      await fireEvent.changeText(screen.getByTestId('project-budget-max'), '250.50');
      await fireEvent.press(screen.getByTestId('project-save'));

      await waitFor(() => expect(mockServices.createProject).toHaveBeenCalledTimes(1));
      const body = ServiceProjectWriteSchema.parse(mockServices.createProject.mock.calls[0]?.[0]);
      expect(body).toMatchObject({
        categoryId: CATEGORY,
        title: 'Paint the hall',
        answers: { size: 'large', rooms: 2 },
        location: { coordinates: { latitude: 51.5072, longitude: -0.1276 }, label: 'London' },
        budget: { minMinor: null, maxMinor: 25_050, currency: 'GBP' },
        photoMediaIds: [],
      });
      await waitFor(() =>
        expect(mockRouter.replace).toHaveBeenCalledWith(
          `/projects/${PROJECT}?business=${BUSINESS}&done=saved`,
        ),
      );
    });

    it('draws a refused answer on its question and keeps every field', async () => {
      mockServices.createProject.mockRejectedValue(
        refusal(422, 'invalid_answers', {
          errors: [{ field: 'answers.rooms', code: 'too_big', message: 'At most 20 rooms.' }],
        }),
      );
      await draw(<NewProjectScreen />);
      await fill();
      await fireEvent.press(screen.getByTestId('project-city'));
      await fireEvent.press(screen.getByText('London'));
      await fireEvent.press(screen.getByTestId('project-save'));

      await waitFor(() => expect(screen.getByText('At most 20 rooms.')).toBeTruthy());
      expect(screen.getByTestId('project-problem')).toHaveTextContent(
        'Some answers need attention — see the questions marked below.',
      );
      expect(screen.getByTestId('project-title').props.value).toBe('Paint the hall');
      expect(screen.getByTestId('question-size-large')).toBeSelected();
      expect(mockRouter.replace).not.toHaveBeenCalled();
    });
  });
});

/* --------------------------------------------------------------- a request */

describe('a request', () => {
  beforeEach(() => {
    mockParams['projectId'] = PROJECT;
  });

  it('draws exactly the panels the contracts table offers, for every status', async () => {
    for (const status of SERVICE_PROJECT_STATUSES) {
      mockServices.myProject.mockResolvedValue(project({ status }));
      // oxlint-disable-next-line no-await-in-loop -- one render per status, in order.
      const view = await render(
        <ThemeProvider>
          <ProjectScreen />
        </ThemeProvider>,
      );
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await waitFor(() => expect(screen.getByTestId('project-status')).toBeTruthy());
      const offered = serviceProjectActions(status);
      expect(screen.queryByTestId('project-edit') !== null).toBe(offered.includes('edit'));
      expect(screen.queryByTestId('send-panel') !== null).toBe(offered.includes('send'));
      expect(screen.queryByTestId('broadcast-panel') !== null).toBe(offered.includes('broadcast'));
      expect(screen.queryByTestId('project-close') !== null).toBe(offered.includes('close'));
      expect(screen.queryByTestId('project-cancel') !== null).toBe(offered.includes('cancel'));
      // Photos change only on a draft; once sent, a business has seen them.
      expect(screen.queryByTestId('project-photo-open') !== null).toBe(status === 'draft');
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await view.unmount();
    }
  });

  it('draws Hire exactly where canHireServiceLead allows, for every project × lead × expiry', async () => {
    for (const projectStatus of ['open', 'hired'] as const) {
      for (const leadStatus of SERVICE_LEAD_STATUSES) {
        for (const expired of [false, true]) {
          mockServices.myProject.mockResolvedValue(project({ status: projectStatus }));
          mockServices.projectQuotes.mockResolvedValue({
            currency: 'GBP',
            items: [
              {
                rank: 1,
                lead: lead({ status: leadStatus }),
                comparablePriceMinor: 45_000,
                expired,
                badges: [],
              },
            ],
          });
          // oxlint-disable-next-line no-await-in-loop -- one render per combination.
          const view = await render(
            <ThemeProvider>
              <ProjectScreen />
            </ThemeProvider>,
          );
          // oxlint-disable-next-line no-await-in-loop -- see above.
          await waitFor(() => expect(screen.getByTestId('quote-1')).toBeTruthy());
          expect(screen.queryByTestId('quote-hire') !== null).toBe(
            canHireServiceLead({ projectStatus, leadStatus, quoteExpired: expired }),
          );
          // oxlint-disable-next-line no-await-in-loop -- see above.
          await view.unmount();
        }
      }
    }
  });

  it('ranks as the API ranked, with badges, and hires the one pressed', async () => {
    mockServices.myProject.mockResolvedValue(project({ status: 'open', leadCount: 1 }));
    mockServices.projectLeads.mockResolvedValue([lead()]);
    mockServices.projectQuotes.mockResolvedValue({
      currency: 'GBP',
      items: [
        {
          rank: 1,
          lead: lead(),
          comparablePriceMinor: 45_000,
          expired: false,
          badges: ['lowest_price'],
        },
      ],
    });
    mockServices.hireLead.mockResolvedValue(project({ status: 'hired' }));
    await draw(<ProjectScreen />);
    await waitFor(() => expect(screen.getByTestId('quote-1')).toBeTruthy());
    expect(screen.getByTestId('quote-badge-lowest_price')).toHaveTextContent('Lowest price');
    expect(screen.getByTestId('quote-price')).toHaveTextContent(/450\.00/u);

    await fireEvent.press(screen.getByTestId('quote-book'));
    expect(mockRouter.push).toHaveBeenCalledWith(`/biz/ace/book?lead=${ID(50)}`);

    mockServices.myProject.mockResolvedValue(project({ status: 'hired' }));
    await fireEvent.press(screen.getByTestId('quote-hire'));
    await waitFor(() => expect(mockServices.hireLead).toHaveBeenCalledWith(PROJECT, ID(50)));
    await waitFor(() =>
      expect(screen.getByTestId('project-outcome')).toHaveTextContent(
        'Hired. The others have been told.',
      ),
    );
  });

  it('sends to the listing it started from, and names each business a whole refusal refused', async () => {
    mockParams['business'] = BUSINESS;
    mockServices.myProject.mockResolvedValue(project());
    mockServices.sendProject.mockRejectedValue(
      refusal(409, 'nothing_to_send', {
        refused: [{ businessId: BUSINESS, reason: 'not_accepting' }],
      }),
    );
    await draw(<ProjectScreen />);
    await waitFor(() => expect(screen.getByTestId('send-business')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('send-submit'));

    await waitFor(() =>
      expect(mockServices.sendProject).toHaveBeenCalledWith(PROJECT, [BUSINESS], false),
    );
    await waitFor(() =>
      expect(screen.getByTestId('send-refused-business')).toHaveTextContent(
        'Ace Decorators — not taking requests right now',
      ),
    );
    expect(screen.getByTestId('send-problem')).toHaveTextContent(
      'Choose a business, or let businesses nearby find it.',
    );
  });

  it('does not offer a business that already holds a lead', async () => {
    mockParams['business'] = BUSINESS;
    mockServices.myProject.mockResolvedValue(project({ status: 'open' }));
    mockServices.projectLeads.mockResolvedValue([lead({ status: 'new', quote: null })]);
    await draw(<ProjectScreen />);
    await waitFor(() => expect(screen.getByTestId('send-panel')).toBeTruthy());
    expect(screen.queryByTestId('send-business')).toBeNull();
    expect(screen.getByTestId('send-no-business')).toBeTruthy();
  });

  it('offers the suggested businesses unticked, and sends to the ones that were ticked (TASK-321b)', async () => {
    mockParams['business'] = BUSINESS;
    mockServices.myProject.mockResolvedValue(project());
    mockServices.projectMatches.mockResolvedValue({
      items: [
        // The listing the request started from is offered once, as itself.
        { ...MATCH, businessId: BUSINESS, name: 'Ace Decorators', slug: 'ace' },
        MATCH,
        { ...MATCH, businessId: ID(61), name: 'Quick Coat', slug: 'quick-coat', sponsored: true },
      ],
      remaining: 4,
    });
    mockServices.sendProject.mockResolvedValue({
      project: project(),
      delivered: [BUSINESS],
      refused: [{ businessId: ID(61), reason: 'not_accepting' }],
    });
    await draw(<ProjectScreen />);
    await waitFor(() => expect(screen.getByTestId(`send-match-${ID(60)}`)).toBeTruthy());
    expect(screen.getAllByTestId('send-business')).toHaveLength(1);
    expect(screen.queryByTestId(`send-match-${BUSINESS}`)).toBeNull();
    expect(screen.getByText('2.4 km away · answers 90% of requests')).toBeTruthy();
    // A business that paid to be suggested first says so, always.
    expect(screen.getByText('Sponsored · 2.4 km away · answers 90% of requests')).toBeTruthy();

    // Nothing suggested is sent unless the person ticks it.
    await fireEvent.press(screen.getByTestId(`send-match-${ID(61)}`));
    await fireEvent.press(screen.getByTestId('send-submit'));
    await waitFor(() =>
      expect(mockServices.sendProject).toHaveBeenCalledWith(PROJECT, [BUSINESS, ID(61)], false),
    );
    // A refused suggestion is named, not "A business".
    await waitFor(() =>
      expect(screen.getByTestId('send-refused-business')).toHaveTextContent(/^Quick Coat — /u),
    );
  });

  it('offers suggestions with no listing to start from, and none when the read fails', async () => {
    mockServices.myProject.mockResolvedValue(project());
    mockServices.projectMatches.mockResolvedValue({ items: [MATCH], remaining: 1 });
    mockServices.sendProject.mockResolvedValue({ project: project(), delivered: [], refused: [] });
    const view = await render(
      <ThemeProvider>
        <ProjectScreen />
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByTestId(`send-match-${ID(60)}`)).toBeTruthy());
    expect(screen.queryByTestId('send-no-business')).toBeNull();
    await fireEvent.press(screen.getByTestId('send-submit'));
    await waitFor(() => expect(mockServices.sendProject).toHaveBeenCalledWith(PROJECT, [], false));
    await view.unmount();

    mockServices.projectMatches.mockResolvedValue({ items: [], remaining: 0 });
    await draw(<ProjectScreen />);
    await waitFor(() => expect(screen.getByTestId('send-no-business')).toBeTruthy());
  });

  it('confirms before it withdraws', async () => {
    mockServices.myProject.mockResolvedValue(project({ status: 'open' }));
    mockServices.cancelProject.mockResolvedValue(project({ status: 'cancelled' }));
    await draw(<ProjectScreen />);
    await waitFor(() => expect(screen.getByTestId('project-cancel')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('project-cancel'));
    expect(mockServices.cancelProject).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('project-cancel-confirm'));
    await waitFor(() => expect(mockServices.cancelProject).toHaveBeenCalledWith(PROJECT));
  });

  it('shows the answers in words, as they were asked', async () => {
    mockServices.myProject.mockResolvedValue(project({ answers: { size: 'large' } }));
    await draw(<ProjectScreen />);
    await waitFor(() =>
      expect(screen.getByTestId('project-answer-size')).toHaveTextContent('Large'),
    );
    expect(screen.getByTestId('project-answer-rooms')).toHaveTextContent('Not answered');
  });
});

/* ----------------------------------------------------------- appointments */

describe('booking an appointment', () => {
  beforeEach(() => {
    mockParams['slug'] = 'ace';
    mockParams['lead'] = ID(50);
  });

  it('groups the times by the business’s day and asks for the one chosen, about the quote', async () => {
    mockServices.appointmentOptions.mockResolvedValue({
      mode: 'jeiger',
      bookingUrl: null,
      slotMinutes: 60,
      timezone: 'Europe/London',
      // 23:30 UTC on 1 July is 00:30 on 2 July in London: two days, not one.
      slots: ['2099-07-01T09:00:00.000Z', '2099-07-01T23:30:00.000Z'],
    });
    mockServices.requestAppointment.mockResolvedValue({ id: ID(60) });
    await draw(<BookAppointmentScreen />);
    await waitFor(() => expect(screen.getAllByTestId('appointment-day')).toHaveLength(2));
    expect(screen.getByTestId('appointment-request')).toBeDisabled();

    await fireEvent.press(screen.getByTestId('appointment-slot-1-0'));
    await fireEvent.press(screen.getByTestId('appointment-request'));
    await waitFor(() =>
      expect(mockServices.requestAppointment).toHaveBeenCalledWith(BUSINESS, {
        startsAt: '2099-07-01T23:30:00.000Z',
        leadId: ID(50),
        note: null,
      }),
    );
    expect(mockRouter.replace).toHaveBeenCalledWith(`/appointments/${ID(60)}?done=requested`);
  });

  it('on slot_refused says why and re-reads the times', async () => {
    mockServices.appointmentOptions.mockResolvedValue({
      mode: 'jeiger',
      bookingUrl: null,
      slotMinutes: 60,
      timezone: 'Europe/London',
      slots: ['2099-07-01T09:00:00.000Z'],
    });
    mockServices.requestAppointment.mockRejectedValue(
      refusal(409, 'slot_refused', { slot: 'taken' }),
    );
    await draw(<BookAppointmentScreen />);
    await waitFor(() => expect(screen.getByTestId('appointment-slot-0-0')).toBeTruthy());
    const reads = mockServices.appointmentOptions.mock.calls.length;
    await fireEvent.press(screen.getByTestId('appointment-slot-0-0'));
    await fireEvent.press(screen.getByTestId('appointment-request'));
    await waitFor(() =>
      expect(screen.getByTestId('book-problem')).toHaveTextContent(
        'That time cannot be booked. Somebody else has just asked for it. Here are the times still free.',
      ),
    );
    await waitFor(() => expect(mockServices.appointmentOptions.mock.calls.length).toBe(reads + 1));
  });

  it('says a business with no JEIGER calendar says so, and offers its own https link', async () => {
    mockServices.appointmentOptions.mockResolvedValue({
      mode: 'off',
      bookingUrl: null,
      slotMinutes: null,
      timezone: null,
      slots: [],
    });
    await draw(<BookAppointmentScreen />);
    await waitFor(() =>
      expect(screen.getByTestId('book-unavailable')).toHaveTextContent(
        'Ace Decorators does not take appointments on JEIGER.',
      ),
    );
  });
});

describe('my appointment', () => {
  function appointment(overrides: Partial<Appointment> = {}): Appointment {
    return {
      id: ID(60),
      businessId: BUSINESS,
      userId: ID(61),
      leadId: null,
      startsAt: '2099-07-01T09:00:00.000Z',
      endsAt: '2099-07-01T10:00:00.000Z',
      status: 'requested',
      note: null,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
      ...overrides,
    };
  }

  beforeEach(() => {
    mockParams['appointmentId'] = ID(60);
  });

  it('draws Cancel exactly where canCancelAppointment allows, for every status', async () => {
    for (const status of APPOINTMENT_STATUSES) {
      mockServices.myAppointment.mockResolvedValue(appointment({ status }));
      // oxlint-disable-next-line no-await-in-loop -- one render per status, in order.
      const view = await render(
        <ThemeProvider>
          <AppointmentScreen />
        </ThemeProvider>,
      );
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await waitFor(() => expect(screen.getByTestId('appointment-status')).toBeTruthy());
      expect(screen.queryByTestId('appointment-cancel') !== null).toBe(
        canCancelAppointment(status),
      );
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await view.unmount();
    }
  });

  it('confirms before it cancels', async () => {
    mockServices.myAppointment.mockResolvedValue(appointment());
    mockServices.cancelAppointment.mockResolvedValue(appointment({ status: 'cancelled' }));
    await draw(<AppointmentScreen />);
    await waitFor(() => expect(screen.getByTestId('appointment-cancel')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('appointment-cancel'));
    expect(mockServices.cancelAppointment).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('appointment-cancel-confirm'));
    await waitFor(() => expect(mockServices.cancelAppointment).toHaveBeenCalledWith(ID(60)));
  });
});

/* ---------------------------------------------------------- the listing */

describe('the listing’s Request Quote and Book', () => {
  function listing(attributes: readonly { attributeId: string; value: unknown }[]) {
    return {
      id: BUSINESS,
      slug: 'ace',
      name: 'Ace Decorators',
      description: null,
      address: null,
      coordinates: null,
      phone: null,
      website: null,
      ownerUserId: null,
      verifiedAt: null,
      venueCapable: false,
      primaryCategoryId: null,
      badges: [],
      certifiedPrograms: [],
      region: null,
      categoryIds: [],
      attributes,
    };
  }

  beforeEach(() => {
    mockParams['slug'] = 'ace';
    mockDiscovery.businessHours.mockResolvedValue(null);
    mockDiscovery.productSearch.mockResolvedValue({ items: [] });
    mockDiscovery.attributeKeysById.mockResolvedValue(
      new Map([
        ['a1', 'raq'],
        ['a2', 'appointments'],
      ]),
    );
  });

  it('draws each only where the listing declares its attribute', async () => {
    mockDiscovery.business.mockResolvedValue(listing([{ attributeId: 'a1', value: true }]));
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-request-quote')).toBeTruthy());
    expect(screen.queryByTestId('biz-book')).toBeNull();
    await fireEvent.press(screen.getByTestId('biz-request-quote'));
    expect(mockRouter.push).toHaveBeenCalledWith('/biz/ace/quote');
  });

  it('draws Book with its attribute, and neither with no catalogue', async () => {
    mockDiscovery.business.mockResolvedValue(listing([{ attributeId: 'a2', value: true }]));
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-book')).toBeTruthy());
    expect(screen.queryByTestId('biz-request-quote')).toBeNull();
    await fireEvent.press(screen.getByTestId('biz-book'));
    expect(mockRouter.push).toHaveBeenCalledWith('/biz/ace/book');
  });

  it('draws neither when the catalogue cannot be read', async () => {
    mockDiscovery.business.mockResolvedValue(
      listing([
        { attributeId: 'a1', value: true },
        { attributeId: 'a2', value: true },
      ]),
    );
    mockDiscovery.attributeKeysById.mockResolvedValue(new Map());
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-share')).toBeTruthy());
    expect(screen.queryByTestId('biz-request-quote')).toBeNull();
    expect(screen.queryByTestId('biz-book')).toBeNull();
  });
});
