/**
 * TASK-130a · every typed event form keeps what was typed when its action
 * refuses it, and still empties after a success as React's reset did.
 *
 * Fifteen forms in `components/events/` were `<form action>`s, which React 19
 * resets once the action settles — a refusal included. They dispatch through
 * `useKeptForm(…, { resetOnSuccess: true })` now. Each row below types into
 * the form's boxes, answers with a refusal (every box as typed), then with a
 * success (every box back to its default). The forms are found by a box's
 * `name`, not a label, so a reworded label does not hide a regression.
 *
 * The actions are mocked: what reaches the API is each action's own suite.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AdPackage,
  AttendanceList,
  EventWaitlistLine,
  FundraisingSummary,
  TicketTier,
} from '@jeiger/contracts';

import en from '../../messages/en.json';

// One router for the whole file, as Next's is stable across renders: a fresh
// object per render makes the door console's `onScanned` a new function every
// time, and its success effect would loop.
const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));

/** Every export of an actions module as a `vi.fn()`, so a test sets what it answers. */
async function mocked(module: Record<string, unknown>): Promise<Record<string, unknown>> {
  return Object.fromEntries(Object.keys(module).map((name) => [name, vi.fn()]));
}
vi.mock('@/actions/event.actions', async (original) => mocked(await original()));
vi.mock('@/actions/attendance.actions', async (original) => mocked(await original()));
vi.mock('@/actions/boost.actions', async (original) => mocked(await original()));
vi.mock('@/actions/giving-manage.actions', async (original) => mocked(await original()));
vi.mock('@/actions/dating.actions', async (original) => mocked(await original()));
vi.mock('@/actions/ticket.actions', async (original) => mocked(await original()));

const eventActions = await import('@/actions/event.actions');
const attendance = await import('@/actions/attendance.actions');
const boost = await import('@/actions/boost.actions');
const giving = await import('@/actions/giving-manage.actions');
const dating = await import('@/actions/dating.actions');
const tickets = await import('@/actions/ticket.actions');

const { AiPlanner } = await import('@/components/events/ai-planner');
const { BoostPanel } = await import('@/components/events/boost-panel');
const { DoorConsole } = await import('@/components/events/door-console');
const { CommentForm, RsvpPanel } = await import('@/components/events/event-page-actions');
const { FundraisingMoney } = await import('@/components/events/fundraising-money');
const { QueueConsole } = await import('@/components/events/queue-console');
const { RsvpSettingsForm } = await import('@/components/events/rsvp-settings-form');
const { ShareDatePanel } = await import('@/components/events/share-date-panel');
const { TicketCatalogue } = await import('@/components/events/ticket-catalogue');
const { TicketCheckout } = await import('@/components/events/ticket-checkout');
const { WaitlistPanel } = await import('@/components/events/waitlist-panel');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const ID = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';
const ID2 = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const AT = '2026-01-15T10:00:00.000Z';

const REFUSED = { ok: false, message: 'Refused for the test.', fieldErrors: [] } as const;

const TIER: TicketTier = {
  id: ID,
  eventId: EVENT,
  name: 'General',
  description: null,
  currency: 'USD',
  priceMinor: 2_500,
  earlyBirdPriceMinor: null,
  earlyBirdUntil: null,
  quantity: null,
  maxPerOrder: 10,
  salesStartAt: null,
  salesEndAt: null,
  position: 0,
  status: 'on_sale',
  soldCount: 0,
  remaining: null,
  createdAt: AT,
  updatedAt: AT,
};

const PACKAGE: AdPackage = {
  id: ID,
  code: 'boost-7',
  kind: 'event_boost',
  name: 'A week',
  description: null,
  durationDays: 7,
  placements: ['event_page'],
  active: true,
  prices: [{ country: null, currency: 'USD', amountMinor: 2_000 }],
};

const DOOR: AttendanceList = {
  eventId: EVENT,
  opensAt: null,
  closesAt: null,
  scannerOpen: true,
  checkedInCount: 0,
  noShowCount: 0,
  undecidedCount: 0,
  rows: [],
};

const LINE: EventWaitlistLine = {
  eventId: EVENT,
  open: true,
  entries: [
    {
      id: ID,
      eventId: EVENT,
      status: 'waiting',
      guests: 0,
      position: 1,
      joinedAt: AT,
      offeredAt: null,
      claimExpiresAt: null,
      resolvedAt: null,
      userId: ID2,
      displayName: 'Ada',
      priority: false,
      positionOverride: null,
    },
  ],
  waitingCount: 1,
  offeredCount: 0,
  priorityBonusMinutes: 0,
  claimWindowMinutes: 30,
};

/** A campaign with one collected gift (refundable) and a payout waiting for an account. */
const SUMMARY: FundraisingSummary = {
  campaign: {
    eventId: EVENT,
    status: 'active',
    goalMinor: 100_000,
    currency: 'GBP',
    deadline: '2026-12-01T18:00:00.000Z',
    closedAt: null,
    totals: {
      goalMinor: 100_000,
      raisedMinor: 5_000,
      remainingMinor: 95_000,
      percent: 5,
      goalReached: false,
      donorCount: 1,
      donationCount: 1,
      pledgedMinor: 0,
      pledgeCount: 0,
    },
    updatedAt: AT,
  },
  feeMinor: 200,
  refundedMinor: 0,
  chargedBackMinor: 0,
  pendingMinor: 0,
  payout: {
    status: 'none',
    dueAt: null,
    paidOutAt: null,
    amountMinor: null,
    blockedReason: 'no_payout_account',
  },
  donations: [
    {
      id: ID,
      eventId: EVENT,
      status: 'paid',
      currency: 'GBP',
      amountMinor: 5_000,
      feeMinor: 200,
      totalMinor: 5_200,
      refundedMinor: 0,
      anonymous: false,
      paidAt: AT,
      createdAt: AT,
      donorName: 'Ada',
    },
  ],
  pledges: [],
};

function draw(node: ReactNode): HTMLElement {
  return render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  ).container;
}

interface Row {
  readonly form: string;
  readonly action: unknown;
  readonly draw: () => ReactNode;
  /** Box `name` → what is typed into it. The first one finds the form. */
  readonly boxes: Readonly<Record<string, string>>;
  /** What the action answers on success; `null` data where the form reads none. */
  readonly success: unknown;
}

const ROWS: readonly Row[] = [
  {
    form: 'ai-planner',
    action: eventActions.suggestEventPlan,
    draw: () => <AiPlanner csrf="x" eventId={EVENT} partyNames={null} />,
    boxes: { prompt: 'a cosy games night' },
    success: { ok: false, message: 'n/a', fieldErrors: [] },
  },
  {
    form: 'boost-panel (headline, body)',
    action: boost.buyBoost,
    draw: () => (
      <BoostPanel
        csrf="x"
        eventId={EVENT}
        eventTitle="Games night"
        packages={[PACKAGE]}
        sellable
        boosts={[]}
        interests={[]}
        locationId={null}
        publishableKey={undefined}
        locale="en"
      />
    ),
    boxes: { headline: 'Come and play', body: 'Board games every Friday' },
    success: {
      ok: true,
      data: { campaignId: ID, clientSecret: null, amountMinor: 2_000, currency: 'USD' },
    },
  },
  {
    form: 'door-console (code)',
    action: attendance.scanAttendeeCode,
    draw: () => <DoorConsole csrf="x" eventId={EVENT} list={DOOR} locale="en" />,
    boxes: { token: 'JG-NOT-A-CODE' },
    success: {
      ok: true,
      data: {
        userId: ID2,
        displayName: 'Ada',
        rsvpStatus: 'going',
        guests: 0,
        attendance: 'checked_in',
        attendanceAt: AT,
        method: 'qr',
      },
    },
  },
  {
    form: 'event-page-actions RSVP (guests)',
    action: eventActions.respondToEvent,
    draw: () => <RsvpPanel csrf="x" eventId={EVENT} current={null} maxGuests={3} />,
    boxes: { guests: '2' },
    success: { ok: true, data: null },
  },
  {
    form: 'event-page-actions comment (body)',
    action: eventActions.postEventComment,
    draw: () => <CommentForm csrf="x" eventId={EVENT} />,
    boxes: { body: 'See you there' },
    success: { ok: true, data: null },
  },
  {
    form: 'fundraising-money campaign (goal)',
    action: giving.saveCampaign,
    draw: () => fundraising(),
    boxes: { goal: '1234.5' },
    success: { ok: true, data: null },
  },
  {
    form: 'fundraising-money refund (reason)',
    action: giving.refundDonation,
    draw: () => fundraising(),
    boxes: { reason: 'Gave twice by mistake' },
    success: { ok: true, data: null },
  },
  {
    form: 'fundraising-money payouts (country)',
    action: giving.startMyPayouts,
    draw: () => fundraising(),
    boxes: { country: 'XX' },
    success: { ok: false, message: 'n/a', fieldErrors: [] },
  },
  {
    form: 'queue-console move (position)',
    action: attendance.moveWaitlistEntry,
    draw: () => <QueueConsole csrf="x" eventId={EVENT} line={LINE} locale="en" />,
    boxes: { position: '7' },
    success: { ok: true, data: null },
  },
  {
    form: 'rsvp-settings-form',
    action: attendance.saveRsvpSettings,
    draw: () => <RsvpSettingsForm csrf="x" eventId={EVENT} settings={null} />,
    boxes: { capacity: '40', maxGuests: '2' },
    success: { ok: true, data: null },
  },
  {
    form: 'share-date-panel (contact row)',
    action: dating.shareDate,
    draw: () => <ShareDatePanel csrf="x" eventId={EVENT} share={null} />,
    boxes: { contactName: 'Sam', contactValue: 'not-an-address' },
    success: { ok: false, message: 'n/a', fieldErrors: [] },
  },
  {
    form: 'ticket-catalogue tier',
    action: tickets.saveTicketTier,
    draw: () => <TicketCatalogue csrf="x" eventId={EVENT} tiers={[]} promos={[]} locale="en" />,
    boxes: { name: 'Early', price: '12.50', quantity: '0' },
    success: { ok: true, data: null },
  },
  {
    form: 'ticket-catalogue promo',
    action: tickets.saveTicketPromo,
    draw: () => <TicketCatalogue csrf="x" eventId={EVENT} tiers={[]} promos={[]} locale="en" />,
    boxes: { code: 'NO SPACES', value: '15' },
    success: { ok: true, data: null },
  },
  {
    form: 'ticket-checkout (quantity, promo code)',
    action: tickets.quoteTickets,
    draw: () => (
      <TicketCheckout
        csrf="x"
        eventId={EVENT}
        tiers={[TIER]}
        locale="en"
        publishableKey={undefined}
        now={Date.parse(AT)}
      />
    ),
    boxes: { [`qty:${ID}`]: '3', promoCode: 'EXPIRED' },
    success: { ok: false, message: 'n/a', fieldErrors: [] },
  },
  {
    form: 'waitlist-panel (guests)',
    action: attendance.joinEventWaitlist,
    draw: () => (
      <WaitlistPanel
        csrf="x"
        eventId={EVENT}
        entry={null}
        maxGuests={2}
        waitingCount={0}
        now={Date.parse(AT)}
        locale="en"
      />
    ),
    boxes: { guests: '1' },
    success: { ok: true, data: null },
  },
];

function fundraising(): ReactNode {
  return (
    <FundraisingMoney
      csrf="x"
      eventId={EVENT}
      summary={SUMMARY}
      zone="Europe/London"
      locale="en-GB"
      defaultCurrency="GBP"
    />
  );
}

type Box = HTMLInputElement | HTMLTextAreaElement;

function boxOf(container: HTMLElement, name: string): Box {
  const box = container.querySelector(`[name="${CSS.escape(name)}"]`);
  if (!(box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement)) {
    throw new Error(`no box named ${name}`);
  }
  return box;
}

/** Types every box, submits the form they share, and waits for the action to answer. */
async function submitTyped(container: HTMLElement, row: Row): Promise<readonly Box[]> {
  const boxes = Object.entries(row.boxes).map(([name, value]) => {
    const box = boxOf(container, name);
    fireEvent.change(box, { target: { value } });
    return box;
  });
  const form = boxes[0]?.form;
  if (form === null || form === undefined) throw new Error(`${row.form}: no form`);
  await act(async () => {
    fireEvent.submit(form);
  });
  return boxes;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('a refused event form keeps every typed box (TASK-130a)', () => {
  it.each(ROWS)('$form', async (row) => {
    vi.mocked(row.action as () => unknown).mockResolvedValue(REFUSED);
    const container = draw(row.draw());
    const boxes = await submitTyped(container, row);

    expect(row.action).toHaveBeenCalledOnce();
    expect(boxes.map((box) => box.value)).toEqual(Object.values(row.boxes));
  });
});

describe('a successful one still empties, as React’s reset did', () => {
  const emptied = ROWS.filter((row) => (row.success as { ok: boolean }).ok);

  it.each(emptied)('$form', async (row) => {
    vi.mocked(row.action as () => unknown).mockResolvedValue(row.success);
    const container = draw(row.draw());
    const boxes = await submitTyped(container, row);

    expect(row.action).toHaveBeenCalledOnce();
    // Back to what the box was drawn with, which is what `form.reset()` restores.
    for (const box of boxes) {
      expect(box.value).toBe(box.defaultValue);
    }
  });
});

describe('the RSVP buttons', () => {
  it('send the answer of the button pressed, which only a submitter carries', async () => {
    vi.mocked(eventActions.respondToEvent).mockResolvedValue(REFUSED);
    const container = draw(<RsvpPanel csrf="x" eventId={EVENT} current={null} maxGuests={0} />);
    const going = container.querySelector('button[name="response"][value="going"]');
    if (!(going instanceof HTMLButtonElement)) throw new Error('no Going button');

    await act(async () => {
      fireEvent.click(going);
    });

    const sent = vi.mocked(eventActions.respondToEvent).mock.calls[0]?.[1];
    expect(sent?.get('response')).toBe('going');
  });
});
