/**
 * TASK-211 · `RPS-5`: `<RpsPaymentDialog>` — the "who pays" pop-up, stage by
 * stage, exactly as the API's view describes it.
 *
 * - The loser is asked Yes / No / Cancel the date.
 * - After a No the loser picks a split (50 and up) or cancels.
 * - The winner sees the loser's split, with Yes / No and no cancel.
 * - After an outage both are asked about an equal split.
 * - The other person waits, with no modal; `none` renders nothing.
 * - Every form carries the event, the key and where to come back to.
 *
 * The Server Action is a stub: this is about the dialog, not the network.
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RpsPaymentView } from '@jeiger/contracts';

import messages from '../../messages/en.json';

vi.mock('@/actions/rps-payment.actions', () => ({
  answerRpsPayment: vi.fn(async () => undefined),
}));

// Radix's radio group measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

const { RpsPaymentDialog } = await import('@/components/play/rps-payment-dialog');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const BASE: RpsPaymentView = {
  eventId: EVENT,
  stage: 'none',
  kind: null,
  lost: null,
  loserPct: null,
  splitSteps: [],
  canCancel: false,
  expiresAt: '2026-11-01T10:00:00.000Z',
};

function show(view: Partial<RpsPaymentView>): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <RpsPaymentDialog
        view={{ ...BASE, ...view }}
        csrf="csrf"
        idempotencyKey="rps-payment:key-0001"
        returnTo={`/events/${EVENT}`}
      />
    </NextIntlClientProvider>,
  );
}

afterEach(cleanup);

describe('<RpsPaymentDialog> (TASK-211)', () => {
  it('asks the loser: Yes, No or Cancel the date', () => {
    show({ stage: 'asked', kind: 'result', lost: true, loserPct: 100, canCancel: true });
    const dialog = screen.getByRole('dialog', { name: 'You lost — will you pay for the date?' });
    expect(dialog).toHaveTextContent('Nothing is charged until you confirm.');
    expect(within(dialog).getByRole('button', { name: "Yes, I'll pay" })).toHaveAttribute(
      'value',
      'yes',
    );
    expect(within(dialog).getByRole('button', { name: 'No' })).toHaveAttribute('value', 'no');
    expect(within(dialog).getByRole('button', { name: 'Cancel the date' })).toHaveAttribute(
      'value',
      'cancel',
    );
  });

  it('carries the event, the key and the way back in the form', () => {
    show({ stage: 'asked', kind: 'result', lost: true, loserPct: 100, canCancel: true });
    const dialog = screen.getByRole('dialog');
    const value = (name: string): string | null =>
      dialog.querySelector(`input[name="${name}"]`)?.getAttribute('value') ?? null;
    expect(value('eventId')).toBe(EVENT);
    expect(value('idempotencyKey')).toBe('rps-payment:key-0001');
    expect(value('returnTo')).toBe(`/events/${EVENT}`);
  });

  it('lets the loser pick a split after a No, highest share first, or cancel', () => {
    show({ stage: 'choosing', lost: true, splitSteps: [100, 90, 80, 70, 60, 50], canCancel: true });
    const dialog = screen.getByRole('dialog', { name: 'Choose another split' });
    const options = within(dialog).getAllByRole('radio');
    expect(options).toHaveLength(6);
    expect(dialog).toHaveTextContent('You pay 70% · they pay 30%');
    expect(dialog).toHaveTextContent('You pay 50% · they pay 50%');
    expect(options[0]).toHaveAttribute('data-state', 'checked');
    expect(within(dialog).getByRole('button', { name: 'Propose this split' })).toHaveAttribute(
      'value',
      'split',
    );
    expect(within(dialog).getByRole('button', { name: 'Cancel the date' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'No' })).toBeNull();
  });

  it('shows the winner the loser’s split, with no cancel', () => {
    show({ stage: 'asked', kind: 'split', lost: false, loserPct: 70, canCancel: false });
    const dialog = screen.getByRole('dialog', { name: 'A split was proposed' });
    expect(dialog).toHaveTextContent('They pay 70% and you pay 30%.');
    expect(within(dialog).getByRole('button', { name: 'Yes' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'No' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Cancel the date' })).toBeNull();
  });

  it('asks both about an equal split after an outage', () => {
    show({ stage: 'asked', kind: 'fallback', lost: null, loserPct: 50, canCancel: false });
    const dialog = screen.getByRole('dialog', { name: 'Confirm an equal split' });
    expect(dialog).toHaveTextContent(
      "We couldn't run the match, so we suggest splitting the cost equally. Nothing is charged until both of you confirm.",
    );
    expect(within(dialog).queryByRole('button', { name: 'Cancel the date' })).toBeNull();
  });

  it('tells the other person to wait, without a modal', () => {
    show({ stage: 'waiting', lost: false });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('rps-payment-waiting')).toHaveTextContent(
      'Waiting for the other person',
    );
  });

  it('renders nothing when nothing is open', () => {
    const { container } = show({ stage: 'none' });
    expect(container).toBeEmptyDOMElement();
  });
});
