/**
 * What the Q&A cards draw, and — more to the point — what they refuse to draw
 * (`QA-1`, feature map §20 · P83d).
 *
 * The four `can*` booleans on a question and its answers exist so a client
 * renders buttons it can press rather than buttons that 403. A card that
 * ignored one of them would look right in every screenshot and be wrong only
 * when somebody pressed it, which is exactly the failure a component test
 * catches and a source grep does not.
 *
 * The owner indicator and the role label are the other half: §20 asks for both,
 * they are resolved per read from the roles held **now** (PRD §12 q560), and a
 * card that dropped `isOwner` would silently turn "the shop answered this" into
 * an anonymous reply.
 */

import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type { QaAnswer, QaQuestion } from '@jeiger/contracts';

import messages from '../../messages/en.json';

vi.mock('@/actions/qa.actions', () => ({
  askQuestion: vi.fn(),
  answerQuestion: vi.fn(),
  voteAnswerHelpful: vi.fn(),
  followQuestion: vi.fn(),
  reportQaPost: vi.fn(),
  askAiQuestion: vi.fn(),
}));

const { QaQuestionCard } = await import('@/components/qa/qa-question-card');

const QUESTION_ID = '11111111-1111-4111-8111-111111111111';
const BUSINESS_ID = '22222222-2222-4222-8222-222222222222';
const ANSWER_ID = '33333333-3333-4333-8333-333333333333';

function answer(overrides: Partial<QaAnswer> = {}): QaAnswer {
  return {
    id: ANSWER_ID,
    questionId: QUESTION_ID,
    author: { id: 'a', displayName: 'Dana', roleLabel: null, isOwner: false },
    body: 'There are twelve spaces at the back.',
    status: 'published',
    helpfulCount: 3,
    votedHelpful: false,
    canEdit: false,
    canDelete: false,
    canModerate: false,
    canVote: true,
    editedAt: null,
    createdAt: '2026-09-01T10:00:00.000Z',
    ...overrides,
  };
}

function question(overrides: Partial<QaQuestion> = {}): QaQuestion {
  return {
    id: QUESTION_ID,
    businessId: BUSINESS_ID,
    author: { id: 'b', displayName: 'Ash', roleLabel: null, isOwner: false },
    body: 'Is there parking nearby?',
    status: 'published',
    answerCount: 1,
    followedByViewer: false,
    canEdit: false,
    canDelete: false,
    canModerate: false,
    canAnswer: true,
    editedAt: null,
    createdAt: '2026-09-01T09:00:00.000Z',
    answers: [answer()],
    ...overrides,
  };
}

function draw(overrides: Partial<QaQuestion> = {}, signedIn = true): void {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <QaQuestionCard
        csrf="csrf-token"
        question={question(overrides)}
        businessSlug="the-old-hall"
        reportReasons={[]}
        signedIn={signedIn}
        answerMax={2_000}
        full={false}
        returnTo="/biz/the-old-hall/qa"
        locale="en"
      />
    </NextIntlClientProvider>,
  );
}

describe('the question card', () => {
  it('links the question to its own page, at the path the notification uses', () => {
    draw();

    expect(screen.getByRole('link', { name: 'Is there parking nearby?' })).toHaveAttribute(
      'href',
      `/biz/the-old-hall/qa/${QUESTION_ID}`,
    );
  });

  it('offers Answer only when `canAnswer` says the API would take one', () => {
    draw();
    expect(screen.getByRole('button', { name: /answer/iu })).toBeInTheDocument();
  });

  it('draws no Answer button when the category has no Q&A section', () => {
    // `canAnswer` is false for a signed-out reader, an unpublished question
    // *and* a category turned off — the surface does not need to know which.
    draw({ canAnswer: false });
    expect(screen.queryByRole('button', { name: /^answer$/iu })).not.toBeInTheDocument();
  });

  it('offers Follow to a signed-in reader', () => {
    draw();
    expect(screen.getByRole('button', { name: /follow/iu })).toBeInTheDocument();
  });

  it('offers a signed-out reader neither Follow nor Report', () => {
    // Both need an account, and the API says so with a 401 rather than a
    // sentence somebody could act on.
    draw({}, false);

    expect(screen.queryByRole('button', { name: /follow/iu })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /report/iu })).not.toBeInTheDocument();
  });

  it('presses Follow as "following" when the viewer already follows it', () => {
    draw({ followedByViewer: true });

    const button = screen.getByRole('button', { name: /following/iu });
    expect(button).toHaveAttribute('aria-pressed', 'true');
  });

  it('says how many more answers there are, and links to them', () => {
    draw({ answerCount: 7 });

    expect(screen.getByRole('link', { name: 'See all 7 answers' })).toHaveAttribute(
      'href',
      `/biz/the-old-hall/qa/${QUESTION_ID}`,
    );
  });

  it('keeps a withdrawn question’s place rather than dropping the thread', () => {
    draw({ body: null, status: 'deleted', author: null });

    expect(screen.getByText(/withdrawn by whoever asked/iu)).toBeInTheDocument();
    // Its answers are other people's words and stay readable.
    expect(screen.getByText('There are twelve spaces at the back.')).toBeInTheDocument();
  });
});

describe('the owner indicator and the role label (§20)', () => {
  it('marks an answer from the business', () => {
    draw({
      answers: [
        answer({ author: { id: 'c', displayName: 'Sam', roleLabel: 'Owner', isOwner: true } }),
      ],
    });

    expect(screen.getByTestId('qa-owner-badge')).toHaveTextContent('From the business');
    expect(screen.getByText('Owner')).toBeInTheDocument();
  });

  it('shows a staff role beside the name without claiming it is the owner', () => {
    draw({
      answers: [
        answer({ author: { id: 'c', displayName: 'Sam', roleLabel: 'Manager', isOwner: false } }),
      ],
    });

    expect(screen.queryByTestId('qa-owner-badge')).not.toBeInTheDocument();
    expect(screen.getByText('Manager')).toBeInTheDocument();
  });

  it('labels nobody when the answer is from a member of the public', () => {
    draw();

    expect(screen.queryByTestId('qa-owner-badge')).not.toBeInTheDocument();
    expect(screen.getByText('Dana')).toBeInTheDocument();
  });
});

describe('the helpful vote', () => {
  it('offers the button when `canVote` allows it', () => {
    draw();
    expect(screen.getByRole('button', { name: /helpful/iu })).toBeInTheDocument();
  });

  it('shows the count as a sentence on your own answer, with no button', () => {
    // A count you can move yourself is not a signal, so the API refuses it —
    // and a button that 403s is worse than a number with no button.
    draw({ answers: [answer({ canVote: false, canEdit: true })] });

    expect(screen.queryByRole('button', { name: /helpful/iu })).not.toBeInTheDocument();
    expect(screen.getByText('3 people found this helpful')).toBeInTheDocument();
  });
});
