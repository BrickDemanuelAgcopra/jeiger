/**
 * `<AnswerForm>` — the invitation form as a participant sees it (P53 · `CS-5`).
 *
 * - It offers exactly the server's actions: none once answered, no
 *   Counter-propose once the rounds are used.
 * - Counter-propose opens the fields the scheme takes: no share control under
 *   the RPS Challenge (`pctSteps: null`), and only the configured steps
 *   otherwise.
 * - A refusal lands on its field and keeps the panel open.
 * - The link form carries the token and participant id; the in-app form does
 *   not.
 *
 * The Server Actions are stubs answering what the real ones answer, so this is
 * about the form, not the network.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvitationForm } from '@jeiger/contracts';

import messages from '../../messages/en.json';

const answerInvitationByLink = vi.fn();
const answerMyInvitation = vi.fn();

vi.mock('@/actions/invitation.actions', () => ({
  answerInvitationByLink: (...args: unknown[]) => answerInvitationByLink(...args),
  answerMyInvitation: (...args: unknown[]) => answerMyInvitation(...args),
}));

const { AnswerForm } = await import('@/components/invitations/answer-form');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const PARTICIPANT = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const TOKEN = 'A'.repeat(43);

const OPEN: InvitationForm = {
  actions: ['approve', 'reject', 'counter'],
  counter: { pctSteps: [10, 20, 30, 40, 50], startsAt: true, venueId: true },
};

function renderForm(
  form: InvitationForm,
  mode: 'link' | 'app' = 'link',
): ReturnType<typeof render> {
  const common = {
    csrf: 'csrf',
    eventId: EVENT,
    idempotencyKey: 'key-00000001',
    form,
    timezone: 'Europe/London',
    startsAt: '2026-10-03T18:00:00.000Z',
    durationMin: 120,
    partySize: 2,
  };
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {mode === 'link' ? (
        <AnswerForm {...common} mode="link" participantId={PARTICIPANT} token={TOKEN} />
      ) : (
        <AnswerForm {...common} mode="app" />
      )}
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  answerInvitationByLink.mockReset();
  answerMyInvitation.mockReset();
});

describe('AnswerForm', () => {
  it('offers the three actions and opens the counter fields on demand', () => {
    renderForm(OPEN);
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveAttribute('value', 'approve');
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveAttribute('value', 'reject');
    expect(screen.queryByLabelText('Your share')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Counter-propose' }));
    const share = screen.getByLabelText('Your share');
    expect(Array.from((share as HTMLSelectElement).options).map((option) => option.value)).toEqual([
      '',
      '10',
      '20',
      '30',
      '40',
      '50',
    ]);
    expect(screen.getByLabelText('Date')).toHaveValue('');
    expect(screen.getByLabelText('Search venues')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send counter-proposal' })).toHaveAttribute(
      'value',
      'counter',
    );
  });

  it('draws no share control under the RPS Challenge, and no Counter-propose once rounds are used', () => {
    const { unmount } = renderForm({ ...OPEN, counter: { ...OPEN.counter, pctSteps: null } });
    fireEvent.click(screen.getByRole('button', { name: 'Counter-propose' }));
    expect(screen.queryByLabelText('Your share')).toBeNull();
    expect(screen.getByLabelText('Date')).toBeInTheDocument();
    unmount();

    renderForm({ ...OPEN, actions: ['approve', 'reject'] });
    expect(screen.queryByRole('button', { name: 'Counter-propose' })).toBeNull();
  });

  it('says the invitation is closed when the server offers nothing', () => {
    renderForm({ ...OPEN, actions: [] });
    expect(screen.getByTestId('invitation-closed')).toHaveTextContent(
      'This invitation cannot be answered any more.',
    );
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('puts a refusal on its field and keeps the counter panel open', async () => {
    answerInvitationByLink.mockResolvedValue({
      ok: false,
      message: 'Check the proposal.',
      code: 'counter_invalid',
      fieldErrors: [
        { path: 'startsAt', code: 'not_in_future', message: 'Propose a time that has not passed.' },
      ],
    });
    const { container } = renderForm(OPEN);
    fireEvent.click(screen.getByRole('button', { name: 'Counter-propose' }));
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2020-01-01' } });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '19:00' } });
    const formElement = container.querySelector('form');
    if (formElement === null) throw new Error('no form');
    fireEvent.submit(formElement);

    await waitFor(() => expect(answerInvitationByLink).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Propose a time that has not passed.')).toBeInTheDocument();
    expect(screen.getByLabelText('Date')).toHaveAttribute('aria-invalid', 'true');
    // Controlled, so the refused proposal is still there to correct.
    expect(screen.getByLabelText('Date')).toHaveValue('2020-01-01');
  });

  it('binds the link form to the token and participant, and the in-app form to neither', () => {
    const { container, unmount } = renderForm(OPEN, 'link');
    expect(container.querySelector('input[name="token"]')).toHaveValue(TOKEN);
    expect(container.querySelector('input[name="participantId"]')).toHaveValue(PARTICIPANT);
    expect(container.querySelector('input[name="timezone"]')).toHaveValue('Europe/London');
    unmount();

    const inApp = renderForm(OPEN, 'app');
    expect(inApp.container.querySelector('input[name="token"]')).toBeNull();
    expect(inApp.container.querySelector('input[name="participantId"]')).toBeNull();
  });
});
