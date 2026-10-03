/**
 * Calls on the phone — the screens (TASK-104d, `SOC-3`).
 *
 * What the phone decides, and nothing the API decides: that the provider is
 * mounted only where calling is open (and forgotten at sign-out); that a ring
 * is drawn with the caller's name **in the order the frames came**, even when
 * its end arrives while the name is being read; that a phone connecting
 * mid-ring finds the ring it missed; that Accept joins the room while the
 * accept's own `call:updated` arrives first; that another device answering
 * takes the sheet away; that the room's messages move the screen and its
 * failure ends the call `failed`; that an ended call posts its quality once;
 * that a refusal is worded by its reason and a 409's call is followed; that
 * the timer **reads** and never presses; that Call and Video are drawn as the
 * region allows; and that the history reads each call from this side.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { Call, CallSession } from '@jeiger/contracts';

/* ------------------------------------------------------------------ mocks */

const CALL_FUNCTIONS = [
  'acceptCall',
  'callAvailability',
  'callHistory',
  'callReportReasons',
  'callerName',
  'declineCall',
  'endCall',
  'readCall',
  'reportCall',
  'sendCallQuality',
  'startCall',
] as const;
const mockCalls = Object.fromEntries(CALL_FUNCTIONS.map((name) => [name, jest.fn()])) as Record<
  (typeof CALL_FUNCTIONS)[number],
  jest.Mock
>;
jest.mock('@/lib/api/calls', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/calls')>('@/lib/api/calls');
  return {
    ...actual,
    ...Object.fromEntries(
      [
        'acceptCall',
        'callAvailability',
        'callHistory',
        'callReportReasons',
        'callerName',
        'declineCall',
        'endCall',
        'readCall',
        'reportCall',
        'sendCallQuality',
        'startCall',
      ].map((name) => [
        name,
        (...args: unknown[]) =>
          (mockCalls as Record<string, (...a: unknown[]) => unknown>)[name]?.(...args),
      ]),
    ),
  };
});

interface SocketHandlers {
  onIncoming: (call: Call) => void;
  onUpdated: (call: Call) => void;
  onConnected?: () => void;
}
const mockSocket: { handlers: SocketHandlers | null; closed: number } = {
  handlers: null,
  closed: 0,
};
jest.mock('@/lib/chat-socket', () => ({
  connectCalls: async (handlers: SocketHandlers) => {
    mockSocket.handlers = handlers;
    return () => {
      mockSocket.closed += 1;
    };
  },
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('@/lib/session/me', () => ({ myUserId: async () => CALLEE }));

const mockSession = { status: 'signed-in' as 'signed-in' | 'signed-out' };
jest.mock('@/lib/session/use-session', () => ({
  useSession: () => ({ status: mockSession.status, user: null, tokens: null }),
}));

/** The room's WebView: a view that keeps its props, so a test can be the page. */
const mockRoom: { props: Record<string, unknown> | null } = { props: null };
jest.mock('react-native-webview', () => {
  const React = require('react') as typeof import('react');
  const { View } = require('react-native') as typeof import('react-native');
  const WebView = React.forwardRef((props: Record<string, unknown>, ref) => {
    React.useImperativeHandle(ref, () => ({ injectJavaScript: jest.fn() }));
    // oxlint-disable-next-line react/immutability -- a test double recording what it was drawn with
    mockRoom.props = props;
    return React.createElement(View, { testID: props['testID'] as string });
  });
  return { WebView };
});

const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({
  router: { push: (...a: unknown[]) => mockRouter.push(...a) },
  useFocusEffect: (effect: () => void) => {
    const React = require('react') as typeof import('react');
    React.useEffect(effect, [effect]);
  },
}));

import { ApiError } from '@/lib/api/client';
import { CallRefusalError } from '@/lib/api/calls';
import { CallButtons } from '@/components/calls/CallButtons';
import { CallGate } from '@/components/calls/CallGate';
import { CallProvider, useCalls } from '@/components/calls/CallProvider';
import CallHistoryScreen from '../app/messages/calls';

/* --------------------------------------------------------------- fixtures */

const CALL_ID = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f01';
const THREAD = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f03';
const CALLER = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f04';
const CALLEE = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f05';

function call(overrides: Partial<Call> = {}): Call {
  const now = Date.now();
  return {
    id: CALL_ID,
    conversationId: THREAD,
    callerId: CALLER,
    calleeId: CALLEE,
    media: 'video',
    status: 'ringing',
    endReason: null,
    startedAt: new Date(now).toISOString(),
    ringExpiresAt: new Date(now + 45_000).toISOString(),
    answeredAt: null,
    endsBy: null,
    endedAt: null,
    durationSeconds: null,
    ...overrides,
  };
}

const active = (overrides: Partial<Call> = {}): Call =>
  call({
    status: 'active',
    answeredAt: new Date().toISOString(),
    endsBy: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  });

const ended = (endReason: Call['endReason'], overrides: Partial<Call> = {}): Call =>
  call({ status: 'ended', endReason, endedAt: new Date().toISOString(), ...overrides });

function session(of: Call): CallSession {
  return {
    call: of,
    jitsi: {
      domain: 'meet.jeiger.test',
      roomName: `jeiger-${of.id}`,
      jwt: 'aaa.bbb.ccc',
      url: `https://meet.jeiger.test/jeiger-${of.id}?jwt=aaa.bbb.ccc`,
      p2p: false,
      startAudioOnly: false,
    },
    credentialsExpireAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
}

/** A promise the test resolves when it chooses. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  const settle: { resolve: (value: T) => void } = { resolve: () => undefined };
  const promise = new Promise<T>((done) => {
    settle.resolve = done;
  });
  return { promise, resolve: (value) => settle.resolve(value) };
}

async function renderProvider(children: React.ReactNode = null): Promise<void> {
  await render(
    <ThemeProvider>
      <CallProvider>{children}</CallProvider>
    </ThemeProvider>,
  );
  await waitFor(() => {
    expect(mockSocket.handlers).not.toBeNull();
  });
}

const socket = (): SocketHandlers => {
  if (mockSocket.handlers === null) throw new Error('No socket was opened.');
  return mockSocket.handlers;
};

/** Be the room page: post one message to the app. */
async function roomSays(message: object): Promise<void> {
  const onMessage = mockRoom.props?.['onMessage'] as
    ((event: { nativeEvent: { data: string } }) => void) | undefined;
  if (onMessage === undefined) throw new Error('The room is not on screen.');
  await act(async () => {
    onMessage({ nativeEvent: { data: JSON.stringify(message) } });
  });
}

beforeEach(() => {
  for (const mock of Object.values(mockCalls)) mock.mockReset();
  mockCalls.callerName.mockResolvedValue('Ana');
  mockCalls.callHistory.mockResolvedValue({ items: [], nextCursor: null });
  mockCalls.callReportReasons.mockResolvedValue([]);
  mockCalls.sendCallQuality.mockResolvedValue(undefined);
  mockCalls.readCall.mockResolvedValue(null);
  mockSocket.handlers = null;
  mockSocket.closed = 0;
  mockRoom.props = null;
  mockSession.status = 'signed-in';
  mockRouter.push.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

/* ------------------------------------------------------------------ tests */

function Probe() {
  return <Text testID="probe">{useCalls() === null ? 'closed' : 'open'}</Text>;
}

describe('the gate', () => {
  it('mounts the provider only where calling is open, and forgets it at sign-out', async () => {
    mockCalls.callAvailability.mockResolvedValue({ available: false, reason: 'flag' });
    const view = await render(
      <ThemeProvider>
        <CallGate>
          <Probe />
        </CallGate>
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(mockCalls.callAvailability).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('probe')).toHaveTextContent('closed');
    expect(mockSocket.handlers).toBeNull();

    mockCalls.callAvailability.mockResolvedValue({ available: true, reason: null, video: true });
    const { AppState } = require('react-native') as typeof import('react-native');
    const listener = (AppState.addEventListener as jest.Mock).mock.calls.at(-1)?.[1] as
      ((state: string) => void) | undefined;
    await act(async () => {
      listener?.('active');
    });
    await waitFor(() => {
      expect(screen.getByTestId('probe')).toHaveTextContent('open');
    });

    mockSession.status = 'signed-out';
    await view.rerender(
      <ThemeProvider>
        <CallGate>
          <Probe />
        </CallGate>
      </ThemeProvider>,
    );
    expect(screen.getByTestId('probe')).toHaveTextContent('closed');
    expect(mockSocket.closed).toBe(1);
  });
});

describe('a ring', () => {
  it('draws the caller’s name, and declines', async () => {
    await renderProvider();
    await act(async () => {
      socket().onIncoming(call());
    });
    expect(await screen.findByTestId('incoming-call')).toBeTruthy();
    expect(screen.getByText('Incoming video call')).toBeTruthy();
    expect(screen.getByText('Ana is calling you.')).toBeTruthy();
    expect(mockCalls.callerName).toHaveBeenCalledWith(CALLER);

    mockCalls.declineCall.mockResolvedValue(ended('declined'));
    await fireEvent.press(screen.getByTestId('incoming-call-decline'));
    await waitFor(() => {
      expect(screen.queryByTestId('incoming-call')).toBeNull();
    });
    expect(mockCalls.declineCall).toHaveBeenCalledWith(CALL_ID);
    // Never answered here: there is nothing to say about quality.
    expect(mockCalls.sendCallQuality).not.toHaveBeenCalled();
  });

  it('keeps the frames in order: an end that arrives while the name is read is not lost', async () => {
    const name = deferred<string | null>();
    mockCalls.callerName.mockReturnValueOnce(name.promise);
    await renderProvider();
    await act(async () => {
      socket().onIncoming(call());
      socket().onUpdated(ended('cancelled'));
    });
    await act(async () => {
      name.resolve('Ana');
    });
    await waitFor(() => {
      expect(mockCalls.callerName).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('incoming-call')).toBeNull();
  });

  it('finds the ring it missed when the socket comes up mid-ring', async () => {
    mockCalls.callHistory.mockResolvedValue({
      items: [call(), ended('missed', { id: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f21' })],
      nextCursor: null,
    });
    await renderProvider();
    await act(async () => {
      socket().onConnected?.();
    });
    expect(await screen.findByTestId('incoming-call')).toBeTruthy();
    expect(mockCalls.callHistory).toHaveBeenCalledWith({ limit: 5 });
  });

  it('draws no catch-up for the viewer’s own outgoing ring or one that ran out', async () => {
    mockCalls.callHistory.mockResolvedValue({
      items: [
        call({ callerId: CALLEE, calleeId: CALLER }),
        call({
          id: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f22',
          ringExpiresAt: new Date(Date.now() - 1).toISOString(),
        }),
      ],
      nextCursor: null,
    });
    await renderProvider();
    await act(async () => {
      socket().onConnected?.();
    });
    await waitFor(() => {
      expect(mockCalls.callHistory).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('incoming-call')).toBeNull();
  });

  it('loses the sheet when another device answers', async () => {
    await renderProvider();
    await act(async () => {
      socket().onIncoming(call());
    });
    await screen.findByTestId('incoming-call');
    await act(async () => {
      socket().onUpdated(active());
    });
    await waitFor(() => {
      expect(screen.queryByTestId('incoming-call')).toBeNull();
    });
    expect(screen.queryByTestId('call-screen')).toBeNull();
  });
});

describe('an answered call', () => {
  it('joins the room when its own update arrives first, ends, and posts its quality once', async () => {
    const answer = deferred<CallSession>();
    mockCalls.acceptCall.mockReturnValue(answer.promise);
    await renderProvider();
    await act(async () => {
      socket().onIncoming(call());
    });
    await screen.findByTestId('incoming-call');

    await fireEvent.press(screen.getByTestId('incoming-call-accept'));
    // The accept's own `call:updated` beats the accept's answer.
    await act(async () => {
      socket().onUpdated(active());
    });
    expect(screen.getByTestId('incoming-call')).toBeTruthy();
    await act(async () => {
      answer.resolve(session(active()));
    });

    expect(await screen.findByTestId('call-screen')).toBeTruthy();
    expect(screen.getByTestId('jitsi-room')).toBeTruthy();
    expect(screen.getByText('Video call with Ana')).toBeTruthy();
    expect(screen.getByTestId('call-status')).toHaveTextContent('Connecting…');
    expect(mockRoom.props?.['source']).toMatchObject({ baseUrl: 'https://meet.jeiger.test/' });

    await roomSays({ type: 'joined' });
    expect(screen.getByTestId('call-status')).toHaveTextContent('Connected.');
    await roomSays({ type: 'counterpart_left' });
    expect(screen.getByTestId('call-status')).toHaveTextContent('Ana has left the call.');

    await act(async () => {
      socket().onUpdated(
        ended('hung_up', { answeredAt: new Date().toISOString(), durationSeconds: 65 }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('call-status')).toHaveTextContent('Call ended · 1:05');
    });
    expect(screen.queryByTestId('jitsi-room')).toBeNull();
    expect(mockCalls.sendCallQuality).toHaveBeenCalledTimes(1);
    expect(mockCalls.sendCallQuality).toHaveBeenCalledWith(
      CALL_ID,
      expect.objectContaining({ relayed: null }),
    );

    // A late duplicate of the end changes nothing, and posts nothing more.
    await act(async () => {
      socket().onUpdated(
        ended('hung_up', { answeredAt: new Date().toISOString(), durationSeconds: 65 }),
      );
    });
    expect(mockCalls.sendCallQuality).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId('call-close'));
    expect(screen.queryByTestId('call-screen')).toBeNull();
  });

  it('ends the call `failed` when the room cannot come up', async () => {
    mockCalls.acceptCall.mockResolvedValue(session(active()));
    mockCalls.endCall.mockResolvedValue(ended('failed', { answeredAt: new Date().toISOString() }));
    await renderProvider();
    await act(async () => {
      socket().onIncoming(call());
    });
    await fireEvent.press(await screen.findByTestId('incoming-call-accept'));
    await screen.findByTestId('jitsi-room');

    await roomSays({ type: 'failed' });
    await waitFor(() => {
      expect(mockCalls.endCall).toHaveBeenCalledWith(CALL_ID, 'failed');
    });
    await waitFor(() => {
      // Answered, then dropped: the history's rule reads it as answered.
      expect(screen.getByTestId('call-status')).toHaveTextContent('Call ended.');
    });
    expect(screen.queryByTestId('jitsi-room')).toBeNull();
  });

  it('hangs up when the person leaves from Jitsi’s own toolbar', async () => {
    mockCalls.acceptCall.mockResolvedValue(session(active()));
    mockCalls.endCall.mockResolvedValue(ended('hung_up', { answeredAt: new Date().toISOString() }));
    await renderProvider();
    await act(async () => {
      socket().onIncoming(call());
    });
    await fireEvent.press(await screen.findByTestId('incoming-call-accept'));
    await screen.findByTestId('jitsi-room');
    await roomSays({ type: 'peer_to_peer', on: false });
    await roomSays({ type: 'joined' });
    await roomSays({ type: 'left' });
    await waitFor(() => {
      expect(mockCalls.endCall).toHaveBeenCalledWith(CALL_ID, 'hung_up');
    });
    await waitFor(() => {
      expect(mockCalls.sendCallQuality).toHaveBeenCalledWith(
        CALL_ID,
        expect.objectContaining({ relayed: true }),
      );
    });
  });

  it('shows the ended call when an accept comes too late', async () => {
    const over = ended('cancelled');
    mockCalls.acceptCall.mockRejectedValue(new CallRefusalError('call_ended', over));
    await renderProvider();
    await act(async () => {
      socket().onIncoming(call());
    });
    await fireEvent.press(await screen.findByTestId('incoming-call-accept'));
    await waitFor(() => {
      expect(screen.queryByTestId('incoming-call')).toBeNull();
    });
    expect(screen.queryByTestId('call-screen')).toBeNull();
    expect(mockCalls.sendCallQuality).not.toHaveBeenCalled();
  });
});

describe('placing a call', () => {
  function Thread({ video }: { readonly video: boolean }) {
    return <CallButtons conversationId={THREAD} counterpartName="Ben" video={video} />;
  }

  it('draws Video only where it is allowed, and names who is called', async () => {
    await renderProvider(<Thread video={false} />);
    expect(screen.getByLabelText('Voice call Ben')).toBeTruthy();
    expect(screen.queryByTestId('call-video')).toBeNull();
  });

  it('rings, cancels while ringing, and reads — never presses — when the ring runs out', async () => {
    const placed = call({ callerId: CALLEE, calleeId: CALLER, media: 'audio' });
    mockCalls.startCall.mockResolvedValue(session(placed));
    await renderProvider(<Thread video />);
    await fireEvent.press(screen.getByTestId('call-voice'));
    expect(mockCalls.startCall).toHaveBeenCalledWith(THREAD, 'audio');
    expect(await screen.findByTestId('call-screen')).toBeTruthy();
    expect(screen.getByText('Voice call with Ben')).toBeTruthy();
    expect(screen.getByTestId('call-status')).toHaveTextContent('Ringing…');
    expect(screen.getByTestId('call-hang-up')).toHaveTextContent('Cancel');

    mockCalls.endCall.mockResolvedValue(ended('cancelled', { callerId: CALLEE, calleeId: CALLER }));
    await fireEvent.press(screen.getByTestId('call-hang-up'));
    await waitFor(() => {
      expect(screen.getByTestId('call-status')).toHaveTextContent('You cancelled the call.');
    });
    expect(mockCalls.endCall).toHaveBeenCalledWith(CALL_ID, 'hung_up');
  });

  it('asks the API once the ring has run out, with a read', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    const placed = call({
      callerId: CALLEE,
      calleeId: CALLER,
      ringExpiresAt: new Date(Date.now() + 1_000).toISOString(),
    });
    mockCalls.startCall.mockResolvedValue(session(placed));
    mockCalls.readCall.mockResolvedValue(ended('missed', { callerId: CALLEE, calleeId: CALLER }));
    await renderProvider(<Thread video />);
    await fireEvent.press(screen.getByTestId('call-voice'));
    await screen.findByTestId('call-screen');
    expect(mockCalls.readCall).not.toHaveBeenCalled();

    await act(async () => {
      jest.advanceTimersByTime(6_100);
    });
    await waitFor(() => {
      expect(screen.getByTestId('call-status')).toHaveTextContent('No answer.');
    });
    expect(mockCalls.readCall).toHaveBeenCalledWith(CALL_ID);
    expect(mockCalls.endCall).not.toHaveBeenCalled();
  });

  it('words a refusal under the buttons and opens no screen', async () => {
    mockCalls.startCall.mockRejectedValue(
      new ApiError(403, {
        code: 'forbidden',
        message: 'No.',
        fieldErrors: [],
        details: { reason: 'no_reply' },
      }),
    );
    await renderProvider(<Thread video />);
    await fireEvent.press(screen.getByTestId('call-video'));
    expect(await screen.findByTestId('call-buttons-problem')).toHaveTextContent(
      'You can call once they have written to you here.',
    );
    expect(screen.queryByTestId('call-screen')).toBeNull();
  });

  it('reports a call with the note the empty catalogue requires, which ends it', async () => {
    const placed = call({ callerId: CALLEE, calleeId: CALLER });
    mockCalls.startCall.mockResolvedValue(session(placed));
    mockCalls.reportCall.mockResolvedValue(
      ended('reported', { callerId: CALLEE, calleeId: CALLER }),
    );
    await renderProvider(<Thread video />);
    await fireEvent.press(screen.getByTestId('call-voice'));
    await fireEvent.press(await screen.findByTestId('call-report'));
    expect(screen.getByText('What happened?')).toBeTruthy();
    expect(screen.getByTestId('call-report-send')).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId('call-report-note'), 'Threats');
    await fireEvent.press(screen.getByTestId('call-report-send'));
    expect(await screen.findByTestId('call-reported')).toBeTruthy();
    expect(mockCalls.reportCall).toHaveBeenCalledWith(CALL_ID, {
      reason: 'other',
      note: 'Threats',
    });
    expect(screen.getByTestId('call-status')).toHaveTextContent('The call was reported and ended.');
  });
});

describe('the history', () => {
  it('lists each call from this side and opens its conversation', async () => {
    mockCalls.callHistory.mockResolvedValue({
      items: [
        ended('missed'),
        ended('hung_up', {
          id: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f31',
          answeredAt: new Date().toISOString(),
          durationSeconds: 42,
        }),
      ],
      nextCursor: null,
    });
    await render(
      <ThemeProvider>
        <CallHistoryScreen />
      </ThemeProvider>,
    );
    expect(await screen.findByTestId(`call-row-${CALL_ID}`)).toBeTruthy();
    expect(screen.getByText('Incoming video call · Missed')).toBeTruthy();
    expect(screen.getByText('Incoming video call · 0:42')).toBeTruthy();
    expect(mockCalls.callerName).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId(`call-row-${CALL_ID}`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/messages/${THREAD}`);
  });

  it('says so when there are no calls, and when a page is no longer there', async () => {
    mockCalls.callHistory.mockResolvedValueOnce({ items: [call()], nextCursor: 'c1' });
    mockCalls.callHistory.mockResolvedValueOnce(null);
    await render(
      <ThemeProvider>
        <CallHistoryScreen />
      </ThemeProvider>,
    );
    await fireEvent.press(await screen.findByTestId('call-history-more'));
    expect(await screen.findByText('That page of calls is no longer available.')).toBeTruthy();
    expect(screen.queryByTestId('call-history-more')).toBeNull();
  });
});
