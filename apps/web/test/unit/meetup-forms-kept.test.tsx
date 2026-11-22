/**
 * The Meetup creation forms keep what was typed when the action refuses it,
 * and word a `can()` refusal themselves (TASK-130b · `EVT-3`, `HOME-4`).
 *
 * React 19 resets a `<form action>` once its action settles, a refusal
 * included; these forms dispatch through `useKeptForm` instead. A spent
 * `events.per_month` answers `denied:quota` with `resetsAt`, which
 * `EventFormError` draws as "more from <when>" rather than the API's "You do not
 * have access to this capability.".
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrganizerEventSchema } from '@jeiger/contracts';

import messages from '../../messages/en.json';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

const createEvent = vi.fn();
const saveEventDetails = vi.fn();
const generateDescription = vi.fn();
const setRecurrence = vi.fn();
const cancelEvent = vi.fn();
const sendInvitations = vi.fn();
vi.mock('@/actions/event.actions', () => ({
  createEvent: (...args: unknown[]) => createEvent(...args),
  saveEventDetails: (...args: unknown[]) => saveEventDetails(...args),
  generateDescription: (...args: unknown[]) => generateDescription(...args),
  setRecurrence: (...args: unknown[]) => setRecurrence(...args),
  setEventCover: vi.fn(),
  cancelEvent: (...args: unknown[]) => cancelEvent(...args),
  copyEvent: vi.fn(),
  deleteDraft: vi.fn(),
  publishEvent: vi.fn(),
  sendInvitations: (...args: unknown[]) => sendInvitations(...args),
}));

const createEventDraft = vi.fn();
vi.mock('@/actions/product.actions', () => ({
  createEventDraft: (...args: unknown[]) => createEventDraft(...args),
  dateInvitees: vi.fn(async () => []),
  recordProductAction: vi.fn(),
}));

const { NewEventForm } = await import('@/components/events/new-event-form');
const { MasonryFeed } = await import('@/components/feed/masonry-feed');
const { DetailsForm } = await import('@/components/events/details-form');
const { OrganizerActions, SendPanel } = await import('@/components/events/organizer-actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const SAM = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const RESETS_AT = '2026-11-01T00:00:00.000Z';

const refused = (code: string, extra: object = {}) => ({
  ok: false,
  message: 'You do not have access to this capability.',
  fieldErrors: [],
  code,
  ...extra,
});

const draft = OrganizerEventSchema.parse({
  id: EVENT,
  type: 'meetup',
  status: 'draft',
  groupId: null,
  organizerUserId: SAM,
  title: 'Dinner',
  description: null,
  startsAt: null,
  durationMin: null,
  timezone: null,
  format: 'in_person',
  isPaid: false,
  venueBusinessId: null,
  locationId: null,
  address: null,
  directions: null,
  categoryId: null,
  coverMediaId: null,
  currency: 'USD',
  createdFromProductId: null,
  themeProductIds: [],
  topicIds: [],
  hosts: [],
  publishedAt: null,
  cancelledAt: null,
  cancelReason: null,
  online: null,
  seriesId: null,
  occurrenceStartsAt: null,
  createdAt: '2026-10-15T10:00:00.000Z',
  updatedAt: '2026-10-15T10:00:00.000Z',
  onlineUrl: null,
  onlinePassword: null,
  onlineInstructions: null,
  onlineLinkHidden: true,
  hasManagedMeeting: false,
  seriesDetached: false,
  state: 'Draft',
});

function draw(node: React.ReactNode): void {
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

function typeInto(label: string, value: string): HTMLInputElement {
  const box = screen.getByLabelText(label);
  if (!(box instanceof HTMLInputElement)) throw new Error(`${label} is not an input`);
  fireEvent.change(box, { target: { value } });
  return box;
}

function submit(name: string): void {
  const button = screen.getByRole('button', { name });
  const form = button.closest('form');
  if (form === null) throw new Error(`${name} is not in a form`);
  fireEvent.submit(form);
}

afterEach(cleanup);
beforeEach(() => {
  for (const action of [
    createEvent,
    saveEventDetails,
    generateDescription,
    setRecurrence,
    cancelEvent,
    sendInvitations,
    createEventDraft,
  ]) {
    action.mockReset();
  }
});

describe('New event', () => {
  const props = { csrf: 'token', kinds: ['meetup'] as const, initialKind: 'meetup' as const };

  it('keeps the title when the plan refuses the kind, and says why', async () => {
    createEvent.mockResolvedValue(refused('denied:plan'));
    draw(<NewEventForm {...props} />);
    const title = typeInto(messages.events.new.titleLabel, 'Board games night');
    submit(messages.events.new.create);

    await waitFor(() => expect(screen.getByTestId('event-denied').dataset.reason).toBe('plan'));
    expect(screen.getByTestId('event-denied').textContent).toBe(messages.events.denied.plan);
    expect(title.value).toBe('Board games night');
    expect(createEvent).toHaveBeenCalledOnce();
  });

  it('leaves any other refusal to the action’s own sentence', async () => {
    createEvent.mockResolvedValue({
      ok: false,
      message: 'The event could not be created.',
      fieldErrors: [],
    });
    draw(<NewEventForm {...props} />);
    const title = typeInto(messages.events.new.titleLabel, 'Board games night');
    submit(messages.events.new.create);

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('The event could not be created.'),
    );
    expect(screen.queryByTestId('event-denied')).toBeNull();
    expect(title.value).toBe('Board games night');
  });
});

describe('Details', () => {
  function drawDetails(allowAi = false): void {
    draw(
      <DetailsForm
        csrf="token"
        event={draft}
        rules={{
          maxThemeProducts: 3,
          minThemeProducts: 0,
          maxTopics: 3,
          maxParticipants: 50,
          titleMaxLength: 500,
          descriptionMaxLength: 10_000,
        }}
        topics={[]}
        people={[]}
        timeZones={['America/New_York', 'UTC']}
        defaultTimeZone="America/New_York"
        allowOnline={false}
        allowHybrid={false}
        allowRecurring={false}
        allowAi={allowAi}
      />,
    );
  }

  it('keeps every typed box when a save is refused', async () => {
    saveEventDetails.mockResolvedValue({
      ok: false,
      message: 'The details could not be saved.',
      fieldErrors: [{ path: 'durationMin', code: 'too_small', message: 'At least one minute.' }],
    });
    drawDetails();
    const title = typeInto(messages.events.details.titleLabel, 'Board games at Lucky’s');
    const address = typeInto(messages.events.details.addressLabel, '12 Main St');
    const directions = typeInto(messages.events.details.directionsLabel, 'Back room');
    submit(messages.events.details.save);

    await waitFor(() => expect(screen.getByText('The details could not be saved.')).toBeTruthy());
    expect(title.value).toBe('Board games at Lucky’s');
    expect(address.value).toBe('12 Main St');
    expect(directions.value).toBe('Back room');
  });

  it('keeps the AI prompt when it is refused, and empties it once a draft comes back', async () => {
    generateDescription.mockResolvedValueOnce(
      refused('denied:quota', { details: { resetsAt: RESETS_AT } }),
    );
    drawDetails(true);
    const prompt = typeInto(messages.events.details.ai.prompt, 'a cosy games night');
    submit(messages.events.details.ai.button);

    await waitFor(() => expect(screen.getByTestId('event-denied').dataset.reason).toBe('quota'));
    expect(prompt.value).toBe('a cosy games night');

    generateDescription.mockResolvedValueOnce({ ok: true, data: { description: 'Come play.' } });
    submit(messages.events.details.ai.button);
    await waitFor(() => expect(prompt.value).toBe(''));
  });
});

describe('Sending and cancelling', () => {
  it('says the month’s events are used up, and when more come, at Send', async () => {
    sendInvitations.mockResolvedValue(
      refused('denied:quota', { details: { resetsAt: RESETS_AT } }),
    );
    draw(
      <SendPanel
        csrf="token"
        eventId={EVENT}
        eventType="meetup"
        missing={[]}
        idempotencyKey="send-key-0001"
      />,
    );
    submit(messages.events.send.send);

    const denied = await screen.findByTestId('event-denied');
    expect(denied.dataset.reason).toBe('quota');
    expect(denied.textContent).toMatch(/^You've used all the events your plan allows for now\./u);
    expect(denied.textContent).toContain('Nov 1, 2026');
    expect(denied.textContent).not.toContain('access to this capability');
  });

  it('keeps the cancel reason when the cancel is refused', async () => {
    cancelEvent.mockResolvedValue({
      ok: false,
      message: 'The event could not be cancelled.',
      fieldErrors: [],
    });
    draw(<OrganizerActions csrf="token" eventId={EVENT} type="meetup" status="published" />);
    fireEvent.click(screen.getByRole('button', { name: messages.events.organizer.cancel }));
    const reason = typeInto(messages.events.organizer.cancelReason, 'The venue flooded');
    submit(messages.events.organizer.cancelYes);

    await waitFor(() => expect(screen.getByText('The event could not be cancelled.')).toBeTruthy());
    expect(reason.value).toBe('The venue flooded');
  });
});

describe('Create Event ▸ Create Meetup Event on a card, once the month’s allowance is spent', () => {
  const card = {
    productId: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b',
    productSlug: 'croissant',
    name: 'Croissant',
    priceMinor: 250,
    currency: 'USD',
    stockStatus: 'in_stock',
    businessId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427',
    businessName: 'Corner Bakery',
    businessSlug: 'corner-bakery',
    image: {
      mediaId: '9b2f6c1e-1d2a-4c3b-8e4f-5a6b7c8d9e0f',
      aspect: 1,
      variants: [{ name: 'card', url: 'https://cdn.jeiger.test/c.webp', width: 400, height: 400 }],
    },
    share: { url: 'https://jeiger.test/p', appUrl: 'jeiger://p' },
    visitUrl: null,
    featured: false,
    sponsored: false,
  } as const;

  function pressMeetup(quotaResets: Partial<Record<'create-meetup-event', string | null>>): void {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    draw(
      <MasonryFeed
        csrf="token"
        signedIn
        initialItems={[card] as never[]}
        initialCursor={null}
        initialHasMore={false}
        columns={{ sm: 1, md: 2, lg: 3, xl: 4, colMinPx: 200, gapPx: 16 }}
        availability={{ 'create-meetup-event': 'upgrade', 'create-date-event': 'hide' }}
        quotaResets={quotaResets}
      />,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Croissant' }), {
      key: 'Enter',
    });
    // q1290: Create Event ▸ Create Meetup Event.
    fireEvent.keyDown(screen.getByRole('menuitem', { name: /^Create Event/u }), {
      key: 'ArrowRight',
    });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Create Meetup Event/u }));
  }

  afterEach(() => vi.unstubAllGlobals());

  it('says the allowance is used and when it comes back, and makes no draft', async () => {
    pressMeetup({ 'create-meetup-event': RESETS_AT });
    await waitFor(() =>
      expect(
        screen.getByText(/^You've used what your plan allows for this\. More from Nov 1, 2026/u),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(messages.feed.upgradeToCreate)).toBeNull();
    expect(createEventDraft).not.toHaveBeenCalled();
  });

  it('still says the plan lacks it when the refusal was the plan’s', async () => {
    pressMeetup({});
    await waitFor(() => expect(screen.getByText(messages.feed.upgradeToCreate)).toBeTruthy());
    expect(createEventDraft).not.toHaveBeenCalled();
  });
});
