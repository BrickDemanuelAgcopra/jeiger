/**
 * Bee's client pieces and the exposure beacon (TASK-105c · `DATE-7`, `FLAG-1`).
 *
 * - The questionnaire draws each question as a named group of radios,
 *   checkboxes or scale points, starts from the saved answers, and its own
 *   `FormData` reads back as exactly the answers on screen (rendered, then
 *   parsed — the form and the reader cannot drift apart).
 * - A proposal card offers Accept and Decline, named with the person, only
 *   while the proposal is open and unanswered; otherwise it says why.
 * - The beacon posts once, with the CSRF header, to the surface's own path,
 *   and renders nothing.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BeeProposal, BeeQuestionView } from '@jeiger/contracts';

import messages from '../../messages/en.json';

vi.mock('@/actions/dating.actions', () => ({
  saveBeeAnswers: vi.fn(async () => ({ ok: true, data: {} })),
  respondToBee: vi.fn(async () => ({ ok: true, data: {} })),
}));
vi.mock('@/lib/client/csrf-client', () => ({ readCsrfCookie: () => 'csrf-cookie' }));

const { BeeQuestionnaire } = await import('@/components/dating/bee-questionnaire');
const { BeeProposalActions } = await import('@/components/dating/bee-proposal-card');
const { ExposureBeacon } = await import('@/components/experiments/exposure-beacon');
const { beeAnswersFromForm } = await import('@/lib/bee-view');
const { CSRF_HEADER } = await import('@/lib/csrf-field');

const QUESTIONS: BeeQuestionView[] = [
  {
    key: 'weekend',
    kind: 'single',
    prompt: { en: 'An ideal Saturday?', es: '¿Un sábado ideal?' },
    options: [
      { key: 'hike', labels: { en: 'A long hike' } },
      { key: 'film', labels: { en: 'A film' } },
    ],
    required: true,
    scale: null,
  },
  {
    key: 'cuisines',
    kind: 'multi',
    prompt: { en: 'Food you love?' },
    options: [
      { key: 'thai', labels: { en: 'Thai' } },
      { key: 'mexican', labels: { en: 'Mexican' } },
      { key: 'greek', labels: { en: 'Greek' } },
    ],
    required: true,
    scale: null,
  },
  {
    key: 'outdoors',
    kind: 'scale',
    prompt: { en: 'How outdoorsy are you?' },
    options: [],
    required: false,
    scale: { min: 1, max: 5 },
  },
];

function withIntl(node: React.ReactNode): React.JSX.Element {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="Europe/London">
      {node}
    </NextIntlClientProvider>
  );
}

describe('BeeQuestionnaire', () => {
  it('draws each question as a named group and reads back what is picked', () => {
    render(
      withIntl(
        <BeeQuestionnaire
          questions={QUESTIONS}
          answers={[{ questionKey: 'weekend', value: ['film'] }]}
          csrf="csrf"
          locale="en"
        />,
      ),
    );

    const weekend = screen.getByRole('group', { name: /An ideal Saturday\?/u });
    expect(within(weekend).getByRole('radio', { name: 'A film' })).toBeChecked();
    expect(screen.getByTestId('bee-missing')).toHaveTextContent(
      '1 required question is unanswered.',
    );

    fireEvent.click(within(weekend).getByRole('radio', { name: 'A long hike' }));
    const cuisines = screen.getByRole('group', { name: /Food you love\?/u });
    fireEvent.click(within(cuisines).getByRole('checkbox', { name: 'Thai' }));
    fireEvent.click(within(cuisines).getByRole('checkbox', { name: 'Greek' }));
    fireEvent.click(within(cuisines).getByRole('checkbox', { name: 'Thai' }));
    const outdoors = screen.getByRole('group', { name: /How outdoorsy are you\?/u });
    expect(outdoors).toHaveAccessibleDescription('1 is the least, 5 the most.');
    fireEvent.click(within(outdoors).getByRole('radio', { name: '4' }));

    expect(screen.queryByTestId('bee-missing')).toBeNull();
    const formElement = screen.getByTestId('bee-questionnaire') as HTMLFormElement;
    expect(beeAnswersFromForm(new FormData(formElement))).toEqual([
      { questionKey: 'weekend', value: ['hike'] },
      { questionKey: 'cuisines', value: ['greek'] },
      { questionKey: 'outdoors', value: 4 },
    ]);
  });

  it('marks each question required or optional, in the reader’s language', () => {
    render(withIntl(<BeeQuestionnaire questions={QUESTIONS} answers={[]} csrf="c" locale="es" />));
    expect(screen.getByRole('group', { name: '¿Un sábado ideal? (Required)' })).toBeVisible();
    expect(screen.getByRole('group', { name: 'How outdoorsy are you? (Optional)' })).toBeVisible();
  });
});

describe('BeeProposalActions', () => {
  const base: BeeProposal = {
    id: '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11',
    counterpartId: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
    reason: null,
    rankedBy: 'answers',
    status: 'open',
    myDecision: 'pending',
    matchId: null,
    expiresAt: '2026-10-07T12:00:00.000Z',
    createdAt: '2026-10-04T12:00:00.000Z',
  };

  it('offers both answers, named with the person, while open and unanswered', () => {
    render(withIntl(<BeeProposalActions proposal={base} name="Ben" csrf="c" />));
    expect(screen.getByRole('button', { name: 'Accept Ben' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Decline Ben' })).toBeEnabled();
    expect(screen.getByText(/^Answer by/u)).toBeVisible();
  });

  it.each([
    [{ myDecision: 'accepted' }, 'waiting', 'You said yes. Waiting for Ben.'],
    [{ status: 'matched', myDecision: 'accepted' }, 'matched', 'You and Ben matched.'],
    [{ status: 'declined' }, 'declined', 'This proposal is closed.'],
    [{ status: 'expired' }, 'expired', 'This proposal expired before you both answered.'],
  ] as const)('%o says %s instead of offering buttons', (overrides, step, text) => {
    render(
      withIntl(<BeeProposalActions proposal={{ ...base, ...overrides }} name="Ben" csrf="c" />),
    );
    expect(screen.queryByRole('button')).toBeNull();
    const line = screen.getByTestId('bee-proposal-step');
    expect(line).toHaveAttribute('data-step', step);
    expect(line).toHaveTextContent(text);
  });
});

describe('ExposureBeacon', () => {
  const fetchMock = vi.fn(async () => new Response('{}'));
  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts once to the surface’s path with the CSRF header, and draws nothing', () => {
    const { container, rerender } = render(<ExposureBeacon surface="liked_you_layout" />);
    rerender(<ExposureBeacon surface="liked_you_layout" />);

    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/experiments/liked_you_layout/exposures',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        headers: { [CSRF_HEADER]: 'csrf-cookie' },
      }),
    );
  });
});
