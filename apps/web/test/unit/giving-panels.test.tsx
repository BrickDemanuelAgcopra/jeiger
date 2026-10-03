/**
 * TASK-103c's surfaces, rendered (`RSVP-5`): the group page's dues panel, a
 * fundraising event's campaign section and the donate checkout.
 *
 * Which controls appear is `memberDuesActions` / `fundraisingDonorActions`,
 * property-tested in `@jeiger/contracts`. What is tested here is the half a
 * contracts test cannot see:
 *
 * - **The price is on the button before the press.** Joining charges at once,
 *   so the total — the plan's amount plus the `dues_fee` for this member — is
 *   drawn from the read's `price`; an unpriceable plan offers no Join at all.
 * - **The three ways a payment ends** each draw their own step: a refusal
 *   `dues_no_saved_method` opens the card step; a `pending` answer with a
 *   client secret runs `handleNextAction` on **that** secret, with no card form
 *   (the card is already on the intent); anything else says what happened.
 * - **The donation's figures are shown before the card** — gift, fee, total.
 * - **An anonymous donor has no name** on the list, and the totals bar is
 *   filled to at most full while its label says how far past the goal it is.
 * - Every refusal the surfaces word has a sentence in both languages.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DonorList, FundraisingView, GroupDuesView, MemberDues } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

// Radix's checkbox measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

const subscribeDues = vi.fn();
const payDues = vi.fn();
const cancelDues = vi.fn();
const donate = vi.fn();
const handleNextAction = vi.fn();
const refresh = vi.fn();
const push = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push }) }));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: 'en', messages: en, namespace: namespace as never }),
}));
vi.mock('@/actions/giving.actions', () => ({
  subscribeDues: (...args: unknown[]) => subscribeDues(...args),
  payDues: (...args: unknown[]) => payDues(...args),
  cancelDues: (...args: unknown[]) => cancelDues(...args),
  donate: (...args: unknown[]) => donate(...args),
  pledge: vi.fn(),
  withdrawPledge: vi.fn(),
}));
vi.mock('@/actions/plan.actions', () => ({ startCardSetup: vi.fn() }));
vi.mock('@/lib/client/stripe', () => ({ stripeFor: () => Promise.resolve(null) }));
vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => ({ handleNextAction, confirmPayment: vi.fn(), confirmSetup: vi.fn() }),
  useElements: () => ({}),
}));

const { DuesPanel } = await import('@/components/groups/dues-panel');
const { FundraisingSection } = await import('@/components/events/fundraising-section');
const { DonateCheckout } = await import('@/components/events/donate-checkout');
const { DUES_REFUSALS, FUNDRAISING_REFUSALS } = await import('@/lib/giving-view');

const GROUP = '7b1d7a64-6c5b-4b5e-9a39-2d5f7c0e1a01';
const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const ID = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';
const AT = '2026-01-15T10:00:00.000Z';
const NOW = new Date('2026-03-01T12:00:00.000Z');

afterEach(cleanup);
beforeEach(() => {
  for (const mock of [
    subscribeDues,
    payDues,
    cancelDues,
    donate,
    handleNextAction,
    refresh,
    push,
  ]) {
    mock.mockReset();
  }
});

function withIntl(node: ReactNode): React.JSX.Element {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      {node}
    </NextIntlClientProvider>
  );
}

/* ------------------------------------------------------------------ dues */

const mine = (overrides: Partial<MemberDues> = {}): MemberDues => ({
  id: ID,
  groupId: GROUP,
  status: 'active',
  interval: 'month',
  currency: 'CAD',
  feeExempt: false,
  currentPeriodStart: AT,
  currentPeriodEnd: '2026-02-15T10:00:00.000Z',
  trialEndsAt: null,
  nextChargeAt: '2026-02-15T10:00:00.000Z',
  cancelAtPeriodEnd: false,
  openCharge: null,
  createdAt: AT,
  ...overrides,
});

function duesView(overrides: Partial<GroupDuesView> = {}): GroupDuesView {
  return {
    plan: {
      groupId: GROUP,
      status: 'active',
      amountMinor: 1_000,
      currency: 'CAD',
      interval: 'month',
      trialDays: 0,
      updatedAt: AT,
    },
    mine: null,
    trialAvailable: false,
    price: {
      currency: 'CAD',
      amountMinor: 1_000,
      feeMinor: 40,
      totalMinor: 1_040,
      feeExempt: false,
    },
    ...overrides,
  };
}

function drawDues(view: GroupDuesView, publishableKey: string | undefined = 'pk_test'): void {
  render(
    withIntl(
      <DuesPanel
        csrf="token"
        groupId={GROUP}
        slug="hikers"
        view={view}
        locale="en-CA"
        publishableKey={publishableKey}
      />,
    ),
  );
}

describe('the dues panel', () => {
  it('draws nothing for a group with no plan and no dues', () => {
    drawDues(duesView({ plan: null, price: null }));
    expect(screen.queryByTestId('dues-panel')).not.toBeInTheDocument();
  });

  it('puts the total — fee included — on the Join button before anybody presses it', () => {
    drawDues(duesView());
    expect(screen.getByTestId('dues-price')).toHaveTextContent('$10.00 a month');
    expect(screen.getByTestId('dues-fee')).toHaveTextContent('Plus a $0.40 service fee — $10.40');
    expect(screen.getByTestId('dues-join')).toHaveTextContent('Join for $10.40');
    expect(screen.queryByTestId('dues-cancel')).not.toBeInTheDocument();
  });

  it('says an exempt member pays no fee, and charges them the plan’s amount', () => {
    drawDues(
      duesView({
        price: {
          currency: 'CAD',
          amountMinor: 1_000,
          feeMinor: 0,
          totalMinor: 1_000,
          feeExempt: true,
        },
      }),
    );
    expect(screen.getByTestId('dues-fee')).toHaveTextContent('No service fee on your plan.');
    expect(screen.getByTestId('dues-join')).toHaveTextContent('Join for $10.00');
  });

  it('offers no Join when the price cannot be shown', () => {
    drawDues(duesView({ price: null }));
    expect(screen.queryByTestId('dues-join')).not.toBeInTheDocument();
    expect(screen.getByText(/joining is paused/u)).toBeInTheDocument();
  });

  it('offers a first-time member the trial, free', () => {
    drawDues(
      duesView({
        trialAvailable: true,
        plan: { ...duesView().plan!, trialDays: 14 },
      }),
    );
    expect(screen.getByTestId('dues-trial')).toHaveTextContent('Your first 14 days are free.');
    expect(screen.getByTestId('dues-join')).toHaveTextContent('Start your free trial');
  });

  it('shows a paid-up member where they stand, and only the way out', () => {
    drawDues(duesView({ mine: mine() }));
    expect(screen.getByTestId('dues-status')).toHaveTextContent('paid');
    expect(screen.getByTestId('dues-mine')).toHaveTextContent('Paid through');
    expect(screen.getByTestId('dues-cancel')).toBeInTheDocument();
    expect(screen.queryByTestId('dues-join')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dues-pay')).not.toBeInTheDocument();
  });

  it('offers a member whose renewal failed the period they owe, and when it is retried', () => {
    drawDues(
      duesView({
        mine: mine({
          status: 'past_due',
          openCharge: {
            id: ID,
            status: 'open',
            periodStart: AT,
            periodEnd: AT,
            currency: 'CAD',
            amountMinor: 1_000,
            feeMinor: 40,
            totalMinor: 1_040,
            refundedMinor: 0,
            attempts: 2,
            nextRetryAt: '2026-02-18T10:00:00.000Z',
            paidAt: null,
            createdAt: AT,
          },
        }),
      }),
    );
    expect(screen.getByTestId('dues-owed')).toHaveTextContent('Owed: $10.40');
    expect(screen.getByTestId('dues-mine')).toHaveTextContent('try again on');
    expect(screen.getByTestId('dues-pay')).toHaveTextContent('Pay $10.40');
    expect(screen.getByTestId('dues-cancel')).toBeInTheDocument();
  });

  it('opens the card step when the API says there is no saved card', async () => {
    subscribeDues.mockResolvedValueOnce({
      ok: false,
      message: 'Save a card first.',
      fieldErrors: [],
      code: 'dues_no_saved_method',
    });
    drawDues(duesView());
    fireEvent.click(screen.getByTestId('dues-join'));
    expect(await screen.findByTestId('dues-add-card')).toHaveTextContent(
      'Dues renew on a saved card. Add one to join.',
    );
    // The form's key went with the press.
    const sent = subscribeDues.mock.calls[0]?.[1] as FormData;
    expect(sent.get('idempotencyKey')).toMatch(/^[0-9a-f-]{36}$/u);
    expect(sent.get('groupId')).toBe(GROUP);
  });

  it('finishes a 3-D Secure challenge on the secret it was given, with no card form', async () => {
    subscribeDues.mockResolvedValueOnce({
      ok: true,
      data: { dues: mine({ status: 'pending' }), transactionId: ID, clientSecret: 'pi_123_secret' },
    });
    handleNextAction.mockResolvedValueOnce({ paymentIntent: { status: 'succeeded' } });
    drawDues(duesView());
    fireEvent.click(screen.getByTestId('dues-join'));
    expect(await screen.findByTestId('dues-challenge')).toBeInTheDocument();
    expect(screen.queryByTestId('payment-element')).not.toBeInTheDocument();
    // Not refreshed yet: a refresh now would unmount the challenge with the join button.
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm payment' }));
    await waitFor(() =>
      expect(handleNextAction).toHaveBeenCalledWith({ clientSecret: 'pi_123_secret' }),
    );
    expect(await screen.findByTestId('dues-done')).toHaveTextContent(
      'Your payment is being confirmed.',
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('says the dues are paid when the card needed nothing more — the secret alone asks nothing', async () => {
    // The API answers the client secret on every on-session charge, success included.
    subscribeDues.mockResolvedValueOnce({
      ok: true,
      data: { dues: mine({ status: 'active' }), transactionId: ID, clientSecret: 'pi_123_secret' },
    });
    drawDues(duesView());
    fireEvent.click(screen.getByTestId('dues-join'));
    expect(await screen.findByTestId('dues-done')).toHaveTextContent(
      "You're paying dues to this group.",
    );
    expect(screen.queryByTestId('dues-challenge')).not.toBeInTheDocument();
    expect(handleNextAction).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
  });

  it('says a trial started and refreshes, when the API answers at once', async () => {
    subscribeDues.mockResolvedValueOnce({
      ok: true,
      data: { dues: mine({ status: 'trialing' }), transactionId: null, clientSecret: null },
    });
    drawDues(duesView({ trialAvailable: true, plan: { ...duesView().plan!, trialDays: 7 } }));
    fireEvent.click(screen.getByTestId('dues-join'));
    expect(await screen.findByTestId('dues-done')).toHaveTextContent(
      'Your free trial has started.',
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('words a refusal it knows, in the member’s language', async () => {
    subscribeDues.mockResolvedValueOnce({
      ok: false,
      message: 'raw',
      fieldErrors: [],
      code: 'dues_not_member',
    });
    drawDues(duesView());
    fireEvent.click(screen.getByTestId('dues-join'));
    expect(await screen.findByTestId('dues-refusal')).toHaveTextContent(
      'Join the group first — dues are for members.',
    );
  });

  it('still lets somebody paying a retired plan stop', () => {
    drawDues(
      duesView({
        plan: { ...duesView().plan!, status: 'retired' },
        price: null,
        mine: mine(),
      }),
    );
    expect(screen.getByText('This group no longer takes dues.')).toBeInTheDocument();
    expect(screen.getByTestId('dues-cancel')).toBeInTheDocument();
  });
});

/* ------------------------------------------------------------ fundraising */

function campaignView(overrides: Partial<FundraisingView> = {}): FundraisingView {
  return {
    campaign: {
      eventId: EVENT,
      status: 'active',
      goalMinor: 100_000,
      currency: 'CAD',
      deadline: '2026-04-01T00:00:00.000Z',
      closedAt: null,
      totals: {
        goalMinor: 100_000,
        raisedMinor: 140_000,
        remainingMinor: 0,
        percent: 140,
        goalReached: true,
        donorCount: 3,
        donationCount: 4,
        pledgedMinor: 2_500,
        pledgeCount: 1,
      },
      updatedAt: AT,
    },
    canDonate: true,
    mine: { donations: [], pledge: null },
    ...overrides,
  };
}

const DONORS: DonorList = {
  items: [
    { displayName: 'Ada', anonymous: false, amountMinor: 5_000, currency: 'CAD', at: AT },
    { displayName: null, anonymous: true, amountMinor: 9_000, currency: 'CAD', at: AT },
    // Not anonymous, but no name was found (no profile row): never called "Anonymous".
    { displayName: null, anonymous: false, amountMinor: 1_000, currency: 'CAD', at: AT },
  ],
  total: 5,
};

async function drawCampaign(
  view: FundraisingView,
  options: { signedIn?: boolean; donated?: boolean } = {},
): Promise<void> {
  const section = await FundraisingSection({
    csrf: 'token',
    eventId: EVENT,
    view,
    donors: DONORS,
    locale: 'en-CA',
    signedIn: options.signedIn ?? true,
    donated: options.donated ?? false,
    now: NOW,
    pagePath: `/events/${EVENT}`,
  });
  render(withIntl(section));
}

describe('the fundraising section', () => {
  it('fills the bar to full past the goal while the label says how far past it is', async () => {
    await drawCampaign(campaignView());
    const bar = screen.getByRole('progressbar', { name: 'Raised towards the goal' });
    expect(bar).toHaveAttribute('value', '100');
    const totals = screen.getByTestId('fundraising-totals');
    expect(totals).toHaveTextContent('$1,400.00 raised');
    expect(totals).toHaveTextContent('of $1,000.00');
    expect(totals).toHaveTextContent('140% · goal reached');
    expect(totals).toHaveTextContent('3 donors');
    expect(totals).toHaveTextContent('$25.00 pledged');
  });

  it('names a donor who did not ask otherwise, and nobody who did', async () => {
    await drawCampaign(campaignView());
    const lines = screen.getAllByTestId('fundraising-donor');
    expect(lines[0]).toHaveTextContent('Ada');
    expect(lines[1]).toHaveTextContent('Anonymous');
    expect(lines[1]).toHaveTextContent('$90.00');
    expect(lines[2]).toHaveTextContent('A supporter');
    expect(screen.getByText('and 2 more gifts')).toBeInTheDocument();
  });

  it('offers Donate and a pledge while it takes gifts', async () => {
    await drawCampaign(campaignView());
    expect(screen.getByTestId('fundraising-donate')).toHaveAttribute(
      'href',
      `/events/${EVENT}/donate`,
    );
    expect(screen.getByTestId('pledge-form')).toBeInTheDocument();
  });

  it('offers keeping or withdrawing an open pledge instead of a second one', async () => {
    await drawCampaign(
      campaignView({
        mine: {
          donations: [],
          pledge: {
            id: ID,
            eventId: EVENT,
            status: 'open',
            currency: 'CAD',
            amountMinor: 2_500,
            anonymous: false,
            fulfilledDonationId: null,
            createdAt: AT,
          },
        },
      }),
    );
    expect(screen.getByTestId('fundraising-keep-pledge')).toHaveAttribute(
      'href',
      `/events/${EVENT}/donate?pledge=1`,
    );
    expect(screen.getByTestId('fundraising-my-pledge')).toHaveTextContent('You pledged $25.00.');
    expect(screen.getByTestId('pledge-withdraw')).toBeInTheDocument();
    expect(screen.queryByTestId('pledge-form')).not.toBeInTheDocument();
  });

  it('takes nothing new after the deadline by the server’s clock, and says it closed', async () => {
    await drawCampaign(
      campaignView({
        campaign: { ...campaignView().campaign!, deadline: '2026-03-01T11:00:00.000Z' },
      }),
    );
    expect(screen.queryByTestId('fundraising-donate')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pledge-form')).not.toBeInTheDocument();
    expect(screen.getByTestId('fundraising-when')).toHaveTextContent('This campaign has closed.');
  });

  it('asks a visitor to sign in, and thanks a donor who is back from the card', async () => {
    await drawCampaign(campaignView({ canDonate: false, mine: null }), { signedIn: false });
    expect(screen.getByText('Sign in to donate or pledge.')).toBeInTheDocument();
    cleanup();
    await drawCampaign(campaignView(), { donated: true });
    expect(screen.getByTestId('fundraising-thanks')).toBeInTheDocument();
  });

  it('lists the donor’s own gifts with their status', async () => {
    await drawCampaign(
      campaignView({
        mine: {
          pledge: null,
          donations: [
            {
              id: ID,
              eventId: EVENT,
              status: 'pending',
              currency: 'CAD',
              amountMinor: 2_000,
              feeMinor: 80,
              totalMinor: 2_080,
              refundedMinor: 0,
              anonymous: false,
              pledgeId: null,
              paidAt: null,
              createdAt: AT,
            },
          ],
        },
      }),
    );
    expect(screen.getByTestId('fundraising-my-gifts')).toHaveTextContent('$20.00 · processing');
  });
});

describe('the donate checkout', () => {
  it('shows the gift, the fee and the total before the card is taken', async () => {
    donate.mockResolvedValueOnce({
      ok: true,
      data: {
        donation: {
          id: ID,
          eventId: EVENT,
          status: 'pending',
          currency: 'CAD',
          amountMinor: 2_500,
          feeMinor: 100,
          totalMinor: 2_600,
          refundedMinor: 0,
          anonymous: false,
          pledgeId: null,
          paidAt: null,
          createdAt: AT,
        },
        transactionId: ID,
        clientSecret: 'pi_9_secret',
      },
    });
    render(
      withIntl(
        <DonateCheckout
          csrf="token"
          eventId={EVENT}
          currency="CAD"
          locale="en-CA"
          publishableKey="pk_test"
          pledge={null}
        />,
      ),
    );
    fireEvent.change(screen.getByTestId('donate-amount'), { target: { value: '25' } });
    fireEvent.click(screen.getByTestId('donate-next'));
    const summary = await screen.findByTestId('donate-summary');
    expect(summary).toHaveTextContent('$25.00');
    expect(screen.getByTestId('donate-fee')).toHaveTextContent('$1.00');
    expect(screen.getByTestId('donate-total')).toHaveTextContent('$26.00');
    expect(screen.getByTestId('payment-element')).toBeInTheDocument();
    expect(screen.getByTestId('donate-pay')).toHaveTextContent('Give $26.00');
    const sent = donate.mock.calls[0]?.[1] as FormData;
    expect(sent.get('amount')).toBe('25');
    expect(sent.get('idempotencyKey')).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('fills a kept pledge’s amount and names the pledge', () => {
    render(
      withIntl(
        <DonateCheckout
          csrf="token"
          eventId={EVENT}
          currency="CAD"
          locale="en-CA"
          publishableKey="pk_test"
          pledge={{ id: ID, amountText: '25.00' }}
        />,
      ),
    );
    expect(screen.getByTestId('donate-amount')).toHaveValue('25.00');
    const form = screen.getByTestId('donate-form') as HTMLFormElement;
    expect(new FormData(form).get('pledgeId')).toBe(ID);
  });

  it('says so, and offers no button, on a deployment with no Stripe key', () => {
    render(
      withIntl(
        <DonateCheckout
          csrf="token"
          eventId={EVENT}
          currency="CAD"
          locale="en-CA"
          publishableKey={undefined}
          pledge={null}
        />,
      ),
    );
    expect(screen.getByTestId('donate-no-stripe')).toBeInTheDocument();
    expect(screen.queryByTestId('donate-next')).not.toBeInTheDocument();
  });
});

describe('what a group page loads', () => {
  it('keeps Stripe.js off the page until a challenge or a card step is drawn', () => {
    // `@stripe/stripe-js` injects its script on import; the panel is on every member's group page.
    const source = readFileSync(
      resolve(import.meta.dirname, '../../src/components/groups/dues-panel.tsx'),
      'utf8',
    );
    expect(source).not.toMatch(/from '@stripe\//u);
    expect(source).not.toMatch(/lib\/client\/stripe/u);
    expect(source).toMatch(/lazy\(/u);
  });
});

describe('the copy', () => {
  function keysOf(node: unknown, prefix = ''): string[] {
    if (typeof node !== 'object' || node === null) return [prefix];
    return Object.entries(node).flatMap(([key, value]) =>
      keysOf(value, prefix === '' ? key : `${prefix}.${key}`),
    );
  }

  it('words every refusal the surfaces know, in both languages', () => {
    for (const messages of [en, es]) {
      const refused = messages.giving.refused as Record<string, string>;
      for (const code of [...DUES_REFUSALS, ...FUNDRAISING_REFUSALS]) {
        expect(refused[code], code).toEqual(expect.any(String));
      }
    }
  });

  it('has the same keys in Spanish as in English', () => {
    expect(keysOf(es.giving).sort()).toEqual(keysOf(en.giving).sort());
  });
});
