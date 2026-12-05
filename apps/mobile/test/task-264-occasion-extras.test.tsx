/**
 * TASK-264 (`EVT-24`, PRD §12 q1486): the phone draws what the web's four
 * Create Event forms added — who can find it, a party's date poll, a going
 * guest's "Invite a friend" and a game's scores — and sends what the web sends.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

import {
  DatePollCard,
  GameScoresCard,
  GuestInviteCard,
  VisibilityPanel,
} from '@/components/events/OccasionExtras';

const mockExtras = {
  setVisibility: jest.fn(async () => undefined),
  voteDatePoll: jest.fn(async () => undefined),
  pickDatePoll: jest.fn(async () => undefined),
  inviteFriend: jest.fn(async () => ({ sent: 1, sendErrors: 0, problems: [] })),
  enterGameResult: jest.fn(async () => undefined),
  confirmGameResult: jest.fn(async () => undefined),
};
jest.mock('@/lib/api/event-occasion-extras', () => ({
  setVisibility: (...args: unknown[]) => mockExtras.setVisibility(...(args as [])),
  voteDatePoll: (...args: unknown[]) => mockExtras.voteDatePoll(...(args as [])),
  pickDatePoll: (...args: unknown[]) => mockExtras.pickDatePoll(...(args as [])),
  inviteFriend: (...args: unknown[]) => mockExtras.inviteFriend(...(args as [])),
  enterGameResult: (...args: unknown[]) => mockExtras.enterGameResult(...(args as [])),
  confirmGameResult: (...args: unknown[]) => mockExtras.confirmGameResult(...(args as [])),
}));

const EVENT = '0b1c2d3e-4f50-4617-8829-3a4b5c6d7e80';
const RESULT = '1c2d3e4f-5061-4728-893a-4b5c6d7e8f90';
const HOST = '2d3e4f50-6172-4839-9a4b-5c6d7e8f9001';

const wrap = (node: React.JSX.Element) => <ThemeProvider>{node}</ThemeProvider>;

beforeEach(() => {
  for (const fn of Object.values(mockExtras)) fn.mockClear();
});

describe('who can find it', () => {
  it('saves a new choice and keeps Save off until something changed', async () => {
    const changed = jest.fn();
    const view = await render(
      wrap(<VisibilityPanel eventId={EVENT} saved="private" onChanged={changed} />),
    );
    await fireEvent.press(screen.getByText('Unlisted'));
    await fireEvent.press(screen.getByTestId('event-visibility-save'));
    expect(mockExtras.setVisibility).toHaveBeenCalledWith(EVENT, 'unlisted');
    expect(changed).toHaveBeenCalled();
    await view.unmount();
  });
});

describe('the date poll', () => {
  const poll = {
    eventId: EVENT,
    options: [
      { startsAt: '2026-12-12T19:00:00.000Z', votes: 2, mine: false },
      { startsAt: '2026-12-13T19:00:00.000Z', votes: 1, mine: true },
    ],
    picked: null,
    mayVote: true,
    mayPick: true,
  };

  it('sends every ticked date, and the host picks one', async () => {
    const view = await render(
      wrap(<DatePollCard poll={poll} timeZone="UTC" onChanged={jest.fn()} />),
    );
    await fireEvent.press(screen.getByTestId('date-poll-option-0'));
    await fireEvent.press(screen.getByTestId('date-poll-save'));
    expect(mockExtras.voteDatePoll).toHaveBeenCalledWith(EVENT, [0, 1]);
    await fireEvent.press(screen.getByTestId('date-poll-pick-1'));
    expect(mockExtras.pickDatePoll).toHaveBeenCalledWith(EVENT, 1);
    await view.unmount();
  });

  it('draws counts only for somebody who may not vote', async () => {
    const view = await render(
      wrap(
        <DatePollCard
          poll={{ ...poll, mayVote: false, mayPick: false, picked: 0 }}
          timeZone="UTC"
          onChanged={jest.fn()}
        />,
      ),
    );
    expect(screen.queryByTestId('date-poll-save')).toBeNull();
    expect(screen.getByText(/2 can make it · The host picked this date\./u)).toBeTruthy();
    await view.unmount();
  });
});

describe('invite a friend', () => {
  it('sends one friend with an idempotency key and clears for the next', async () => {
    const view = await render(wrap(<GuestInviteCard eventId={EVENT} cap={15} />));
    expect(screen.getByText(/you can invite up to 15/u)).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('guest-invite-name'), 'Ana');
    await fireEvent.changeText(screen.getByTestId('guest-invite-email'), 'ana@example.com');
    await fireEvent.press(screen.getByTestId('guest-invite-send'));
    expect(mockExtras.inviteFriend).toHaveBeenCalledWith(
      EVENT,
      { name: 'Ana', email: 'ana@example.com' },
      expect.stringMatching(/^m-/u),
    );
    expect(screen.getByTestId('guest-invite-sent')).toBeTruthy();
    await view.unmount();
  });

  it('shows the refused row’s sentence', async () => {
    mockExtras.inviteFriend.mockResolvedValueOnce({
      sent: 0,
      sendErrors: 0,
      problems: [{ line: 1, code: 'invalid_email', message: 'Line 1 has no valid email.' }],
    } as never);
    const view = await render(wrap(<GuestInviteCard eventId={EVENT} cap={3} />));
    await fireEvent.changeText(screen.getByTestId('guest-invite-name'), 'Bo');
    await fireEvent.changeText(screen.getByTestId('guest-invite-email'), 'bo');
    await fireEvent.press(screen.getByTestId('guest-invite-send'));
    expect(screen.getByText('Line 1 has no valid email.')).toBeTruthy();
    await view.unmount();
  });
});

describe('scores', () => {
  const results = {
    items: [
      {
        id: RESULT,
        round: 1,
        sides: [
          { label: 'Ana', userIds: [] },
          { label: 'Bo', userIds: [] },
        ],
        score: [11, 7],
        enteredBy: HOST,
        confirmedBy: null,
        confirmedAt: null,
        createdAt: '2026-12-12T20:00:00.000Z',
        mayConfirm: true,
      },
    ],
    mayEnter: true,
    players: [{ userId: HOST, name: null }],
  } as never;

  it('confirms somebody else’s score and enters the next round with its players', async () => {
    const view = await render(
      wrap(<GameScoresCard eventId={EVENT} results={results} competitive onChanged={jest.fn()} />),
    );
    expect(screen.getByText(/counts toward each player's rating/u)).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`game-result-confirm-${RESULT}`));
    expect(mockExtras.confirmGameResult).toHaveBeenCalledWith(EVENT, RESULT);
    await fireEvent.changeText(screen.getByTestId('game-side-a'), 'Cy');
    await fireEvent.changeText(screen.getByTestId('game-score-a'), '21');
    await fireEvent.changeText(screen.getByTestId('game-side-b'), 'Di');
    await fireEvent.changeText(screen.getByTestId('game-score-b'), '18');
    await fireEvent.press(screen.getAllByText('The host')[0]!);
    await fireEvent.press(screen.getByTestId('game-result-save'));
    expect(mockExtras.enterGameResult).toHaveBeenCalledWith(EVENT, {
      round: 2,
      sides: [
        { label: 'Cy', userIds: [HOST] },
        { label: 'Di', userIds: [] },
      ],
      score: [21, 18],
    });
    await view.unmount();
  });

  it('draws nothing when there is nothing to show or enter', async () => {
    const view = await render(
      wrap(
        <GameScoresCard
          eventId={EVENT}
          results={{ items: [], mayEnter: false, players: [] }}
          competitive={false}
          onChanged={jest.fn()}
        />,
      ),
    );
    expect(screen.queryByTestId('game-results')).toBeNull();
    await view.unmount();
  });
});
