/**
 * TASK-211b · `RPS-5` (PRD §12 q1338): the phone's "will you pay?" pop-up, one
 * case per stage the API can answer.
 *
 * - **The words are the web's**, word for word, in English and Spanish: both
 *   tables are held to `apps/web/messages/{en,es}.json` `play.payment`.
 * - **Each stage offers what the web dialog offers**: the loser's Yes / No /
 *   Cancel the date, the split picker after a No, the winner's Yes / No on the
 *   loser's split, both people's Yes / No on the 50/50, a quiet line while
 *   waiting, and nothing at all for `none`.
 * - **The key belongs to the decision**: a retry of a press reuses its key, and
 *   the same press after an answer the API took is a new decision.
 * - A refusal keeps the sheet open with the API's sentence; a 409 asks the
 *   screen to re-read.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { ErrorEnvelope, RpsPaymentView } from '@jeiger/contracts';

const mockAnswerRpsPayment = jest.fn();
jest.mock('@/lib/api/rps-payment', () => ({
  answerRpsPayment: (...a: unknown[]) => mockAnswerRpsPayment(...a),
}));

import { RpsPaymentSheet } from '@/components/play/RpsPaymentSheet';
import { ApiError } from '@/lib/api/client';
import { RPS_PAYMENT_COPY, rpsPaymentLanguage } from '@/lib/rps-payment-copy';

const EVENT = '9a111111-0000-4000-8000-000000000211';
const wrap = (element: React.ReactElement) => <ThemeProvider>{element}</ThemeProvider>;

const view = (overrides: Partial<RpsPaymentView> = {}): RpsPaymentView => ({
  eventId: EVENT,
  stage: 'asked',
  kind: 'result',
  lost: true,
  loserPct: 100,
  splitSteps: [],
  canCancel: true,
  expiresAt: '2026-11-01T10:00:00.000Z',
  ...overrides,
});

const CHOOSING = view({
  stage: 'choosing',
  kind: null,
  splitSteps: [100, 90, 80, 70, 60, 50],
});
const SPLIT = view({ kind: 'split', lost: false, loserPct: 70, canCancel: false });
const FALLBACK = view({ kind: 'fallback', lost: null, loserPct: 50, canCancel: false });

function catalogue(language: 'en' | 'es'): unknown {
  const file = join(__dirname, '..', '..', 'web', 'messages', `${language}.json`);
  return (JSON.parse(readFileSync(file, 'utf8')) as { play: { payment: unknown } }).play.payment;
}

beforeEach(() => mockAnswerRpsPayment.mockReset());

describe('the words are the web’s', () => {
  it.each(['en', 'es'] as const)('%s is apps/web/messages play.payment, word for word', (lang) => {
    expect(RPS_PAYMENT_COPY[lang]).toEqual(catalogue(lang));
  });

  it.each([
    ['es-ES', 'es'],
    ['es', 'es'],
    ['ES-mx', 'es'],
    ['en-GB', 'en'],
    ['fr-FR', 'en'],
  ] as const)('a device in %s reads %s', (locale, language) => {
    expect(rpsPaymentLanguage(locale)).toBe(language);
  });

  it('Spanish on a Spanish device', async () => {
    await render(wrap(<RpsPaymentSheet view={view()} onChanged={jest.fn()} language="es" />));
    expect(screen.getByText('Has perdido. ¿Pagarás la cita?')).toBeTruthy();
    expect(screen.getByText('Sí, pago yo')).toBeTruthy();
    expect(screen.getByText('Cancelar la cita')).toBeTruthy();
  });
});

describe('each stage', () => {
  it('the loser is asked: Yes, I’ll pay · No · Cancel the date', async () => {
    const onChanged = jest.fn();
    const next = view({ stage: 'none', kind: null });
    mockAnswerRpsPayment.mockResolvedValueOnce(next);
    await render(wrap(<RpsPaymentSheet view={view()} onChanged={onChanged} language="en" />));

    expect(screen.getByText('You lost — will you pay for the date?')).toBeTruthy();
    expect(screen.getByText(RPS_PAYMENT_COPY.en.result.body)).toBeTruthy();
    expect(screen.getByTestId('rps-pay-no')).toBeTruthy();
    expect(screen.getByTestId('rps-pay-cancel')).toBeTruthy();

    await fireEvent.press(screen.getByText("Yes, I'll pay"));
    expect(mockAnswerRpsPayment).toHaveBeenCalledWith(EVENT, { answer: 'yes' }, expect.any(String));
    expect(onChanged).toHaveBeenCalledWith(next);
  });

  it('the loser chooses a split after a No, and may still cancel', async () => {
    mockAnswerRpsPayment.mockResolvedValueOnce(view({ stage: 'waiting', kind: null }));
    await render(wrap(<RpsPaymentSheet view={CHOOSING} onChanged={jest.fn()} language="en" />));

    expect(screen.getByText('Choose another split')).toBeTruthy();
    expect(screen.getByText('Your share')).toBeTruthy();
    for (const pct of CHOOSING.splitSteps) {
      expect(
        screen.getByText(`You pay ${String(pct)}% · they pay ${String(100 - pct)}%`),
      ).toBeTruthy();
    }
    expect(screen.queryByTestId('rps-pay-yes')).toBeNull();
    expect(screen.getByTestId('rps-pay-cancel')).toBeTruthy();

    await fireEvent.press(screen.getByText('You pay 70% · they pay 30%'));
    await fireEvent.press(screen.getByText('Propose this split'));
    expect(mockAnswerRpsPayment).toHaveBeenCalledWith(
      EVENT,
      { answer: 'split', loserPct: 70 },
      expect.any(String),
    );
  });

  it('with no pick, the first step is proposed', async () => {
    mockAnswerRpsPayment.mockResolvedValueOnce(null);
    await render(wrap(<RpsPaymentSheet view={CHOOSING} onChanged={jest.fn()} language="en" />));
    await fireEvent.press(screen.getByText('Propose this split'));
    expect(mockAnswerRpsPayment.mock.calls[0]?.[1]).toEqual({ answer: 'split', loserPct: 100 });
  });

  it('the winner confirms the loser’s split: Yes · No, and no cancel', async () => {
    mockAnswerRpsPayment.mockResolvedValueOnce(view({ stage: 'none', kind: null }));
    await render(wrap(<RpsPaymentSheet view={SPLIT} onChanged={jest.fn()} language="en" />));

    expect(screen.getByText('A split was proposed')).toBeTruthy();
    expect(
      screen.getByText('They pay 70% and you pay 30%. Nothing is charged until you confirm.'),
    ).toBeTruthy();
    expect(screen.queryByTestId('rps-pay-cancel')).toBeNull();

    await fireEvent.press(screen.getByTestId('rps-pay-no'));
    expect(mockAnswerRpsPayment).toHaveBeenCalledWith(EVENT, { answer: 'no' }, expect.any(String));
  });

  it('both are asked about the 50/50 after an outage', async () => {
    await render(wrap(<RpsPaymentSheet view={FALLBACK} onChanged={jest.fn()} language="en" />));
    expect(screen.getByText('Confirm an equal split')).toBeTruthy();
    expect(screen.getByText(RPS_PAYMENT_COPY.en.fallback.body)).toBeTruthy();
    expect(screen.getByText('Yes')).toBeTruthy();
    expect(screen.getByText('No')).toBeTruthy();
    expect(screen.queryByTestId('rps-pay-cancel')).toBeNull();
  });

  it('the other person waits: a quiet line, no sheet', async () => {
    await render(
      wrap(
        <RpsPaymentSheet
          view={view({ stage: 'waiting', kind: null })}
          onChanged={jest.fn()}
          language="en"
        />,
      ),
    );
    expect(screen.getByTestId('rps-payment-waiting')).toHaveTextContent(
      'Waiting for the other person',
    );
    expect(screen.queryByTestId('rps-payment-reopen')).toBeNull();
    expect(screen.queryByTestId('rps-pay-yes')).toBeNull();
  });

  it('nothing open: nothing drawn', async () => {
    await render(
      wrap(
        <RpsPaymentSheet
          view={view({ stage: 'none', kind: null })}
          onChanged={jest.fn()}
          language="en"
        />,
      ),
    );
    expect(screen.toJSON()).toBeNull();
  });
});

describe('the sheet', () => {
  it('closing answers nothing, and the button opens it again', async () => {
    await render(wrap(<RpsPaymentSheet view={view()} onChanged={jest.fn()} language="en" />));
    await fireEvent(screen.getByTestId('rps-payment-sheet'), 'accessibilityAction', {
      nativeEvent: { actionName: 'escape' },
    });
    expect(screen.queryByTestId('rps-pay-yes')).toBeNull();
    expect(mockAnswerRpsPayment).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('rps-payment-reopen'));
    expect(screen.getByTestId('rps-pay-yes')).toBeTruthy();
  });

  it('stays shut while the result sheet is up', async () => {
    await render(
      wrap(<RpsPaymentSheet view={view()} onChanged={jest.fn()} suppressed language="en" />),
    );
    expect(screen.queryByTestId('rps-pay-yes')).toBeNull();
    expect(screen.getByTestId('rps-payment-reopen')).toBeTruthy();
  });
});

describe('answers', () => {
  it('a retry of the same press reuses its key; after an answer, the same press is a new decision', async () => {
    mockAnswerRpsPayment
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(CHOOSING)
      .mockResolvedValueOnce(CHOOSING);
    await render(wrap(<RpsPaymentSheet view={CHOOSING} onChanged={jest.fn()} language="en" />));

    // The first press fails (offline), the second retries it, the third follows an answer.
    await fireEvent.press(screen.getByText('Propose this split'));
    await fireEvent.press(screen.getByText('Propose this split'));
    await fireEvent.press(screen.getByText('Propose this split'));
    const keys = mockAnswerRpsPayment.mock.calls.map((call) => call[2] as string);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('Yes and Cancel on one sheet are two decisions', async () => {
    mockAnswerRpsPayment.mockRejectedValue(new Error('offline'));
    await render(wrap(<RpsPaymentSheet view={view()} onChanged={jest.fn()} language="en" />));
    await fireEvent.press(screen.getByTestId('rps-pay-yes'));
    await fireEvent.press(screen.getByTestId('rps-pay-cancel'));
    const [yes, cancel] = mockAnswerRpsPayment.mock.calls.map((call) => call[2] as string);
    expect(yes).not.toBe(cancel);
  });

  it('a refusal keeps the sheet open with the API’s sentence', async () => {
    const onChanged = jest.fn();
    mockAnswerRpsPayment.mockRejectedValueOnce(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'That split is not one of the steps.',
        fieldErrors: [],
      } as ErrorEnvelope),
    );
    await render(wrap(<RpsPaymentSheet view={CHOOSING} onChanged={onChanged} language="en" />));
    await fireEvent.press(screen.getByText('Propose this split'));

    expect(screen.getByTestId('rps-payment-error')).toHaveTextContent(
      'That split is not one of the steps.',
    );
    expect(screen.getByTestId('rps-split-propose')).toBeTruthy();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('a 409 hands the screen null, to re-read what is true now', async () => {
    const onChanged = jest.fn();
    mockAnswerRpsPayment.mockResolvedValueOnce(null);
    await render(wrap(<RpsPaymentSheet view={view()} onChanged={onChanged} language="en" />));
    await fireEvent.press(screen.getByTestId('rps-pay-yes'));
    expect(onChanged).toHaveBeenCalledWith(null);
  });
});
