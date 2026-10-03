/**
 * TASK-104b · the call UI in a browser tree (`components/calls/*`).
 *
 * - The Jitsi room is built from the session: the deployment's own
 *   `external_api.js`, the room and token, P2P off, the camera off for a
 *   voice call; its events reach the provider; unmounting hangs up and
 *   disposes the frame (how both sides leave at the cap, q1063).
 * - The provider, over a fake `EventSource` and mocked actions: a ring opens
 *   the sheet named after the caller; Accept joins the room; `call:updated`
 *   ended leaves it and posts the quality summary once; Decline sends the
 *   decline and closes the sheet; another device answering closes it too.
 * - Call/Video place a call and word a refusal by its reason.
 * - Every sentence the code can ask for exists in both catalogues.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CALL_OUTCOMES,
  CALL_REFUSALS,
  type Call,
  type CallSession,
  type JitsiSession,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

const startCall = vi.fn();
const acceptCall = vi.fn();
const declineCall = vi.fn();
const endCall = vi.fn();
const reportCall = vi.fn();
const sendCallQuality = vi.fn();
vi.mock('@/actions/calls.actions', () => ({
  startCall: (...args: unknown[]) => startCall(...args),
  acceptCall: (...args: unknown[]) => acceptCall(...args),
  declineCall: (...args: unknown[]) => declineCall(...args),
  endCall: (...args: unknown[]) => endCall(...args),
  reportCall: (...args: unknown[]) => reportCall(...args),
  sendCallQuality: (...args: unknown[]) => sendCallQuality(...args),
}));

/* ------------------------------------------------------------ fake stream */

class FakeEventSource {
  static last: FakeEventSource | null = null;
  readonly listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  close(): void {
    this.closed = true;
  }
  send(name: string, data: unknown): void {
    for (const listener of this.listeners.get(name) ?? []) {
      listener(new MessageEvent(name, { data: JSON.stringify(data) }));
    }
  }
}

/* ------------------------------------------------------- fake IFrame API */

interface FakeApi {
  readonly domain: string;
  readonly options: Record<string, unknown>;
  readonly listeners: Map<string, (payload?: unknown) => void>;
  readonly commands: string[];
  disposed: boolean;
}
const apis: FakeApi[] = [];
const scripts: string[] = [];

function installJitsi(): void {
  window.JitsiMeetExternalAPI = class {
    readonly api: FakeApi;
    constructor(domain: string, options: Record<string, unknown>) {
      this.api = { domain, options, listeners: new Map(), commands: [], disposed: false };
      const parent = options['parentNode'] as HTMLElement;
      parent.append(document.createElement('iframe'));
      apis.push(this.api);
    }
    addListener(event: string, listener: (payload?: unknown) => void): void {
      this.api.listeners.set(event, listener);
    }
    executeCommand(command: string): void {
      this.api.commands.push(command);
    }
    dispose(): void {
      this.api.disposed = true;
    }
  } as never;
  // The loader appends a script and waits for `load`; fire it at once.
  const append = document.head.append.bind(document.head);
  vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
    append(...nodes);
    for (const node of nodes) {
      if (node instanceof HTMLScriptElement) {
        scripts.push(node.src);
        queueMicrotask(() => node.dispatchEvent(new Event('load')));
      }
    }
  });
}

/* ---------------------------------------------------------------- fixtures */

const CALL_ID = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f01';
const THREAD = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f03';
const NOW = Date.now();

function call(overrides: Partial<Call> = {}): Call {
  return {
    id: CALL_ID,
    conversationId: THREAD,
    callerId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f04',
    calleeId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f05',
    media: 'audio',
    status: 'ringing',
    endReason: null,
    startedAt: new Date(NOW).toISOString(),
    ringExpiresAt: new Date(NOW + 45_000).toISOString(),
    answeredAt: null,
    endsBy: null,
    endedAt: null,
    durationSeconds: null,
    ...overrides,
  };
}
const active = (): Call =>
  call({
    status: 'active',
    answeredAt: new Date(NOW).toISOString(),
    endsBy: new Date(NOW + 3_600_000).toISOString(),
  });

const JITSI: JitsiSession = {
  domain: 'meet.jeiger.test',
  roomName: `jeiger-${CALL_ID}`,
  jwt: 'room-token',
  url: `https://meet.jeiger.test/jeiger-${CALL_ID}?jwt=room-token`,
  p2p: false,
  startAudioOnly: true,
};
const session = (c: Call): CallSession => ({
  call: c,
  jitsi: JITSI,
  credentialsExpireAt: new Date(NOW + 3_600_000).toISOString(),
});

const { CallProvider } = await import('@/components/calls/call-provider');
const { CallButtons } = await import('@/components/calls/call-buttons');
const { JitsiRoom } = await import('@/components/calls/jitsi-room');

function wrap(children: ReactNode, messages: typeof en = en): React.JSX.Element {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {children}
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  apis.length = 0;
  scripts.length = 0;
  for (const mock of [startCall, acceptCall, declineCall, endCall, reportCall, sendCallQuality]) {
    mock.mockReset();
  }
  sendCallQuality.mockResolvedValue({ ok: true, data: null });
  vi.stubGlobal('EventSource', FakeEventSource);
  installJitsi();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ room */

describe('JitsiRoom', () => {
  it('joins the session’s room on the deployment’s own script, as the session says', async () => {
    const events = {
      onJoined: vi.fn(),
      onPeerToPeer: vi.fn(),
      onCounterpartLeft: vi.fn(),
      onLeft: vi.fn(),
      onFailed: vi.fn(),
    };
    const { unmount } = render(
      <JitsiRoom session={JITSI} lang="es" title="Call with Ana" {...events} />,
    );
    await waitFor(() => {
      expect(apis).toHaveLength(1);
    });
    const [api] = apis;
    expect(scripts).toContain('https://meet.jeiger.test/external_api.js');
    expect(api?.domain).toBe('meet.jeiger.test');
    expect(api?.options).toMatchObject({
      roomName: `jeiger-${CALL_ID}`,
      jwt: 'room-token',
      lang: 'es',
      configOverwrite: {
        p2p: { enabled: false },
        startWithVideoMuted: true,
        prejoinConfig: { enabled: false },
        deeplinking: { disabled: true },
      },
    });
    expect(screen.getByTitle('Call with Ana').tagName).toBe('IFRAME');

    api?.listeners.get('videoConferenceJoined')?.({});
    api?.listeners.get('p2pStatusChanged')?.({ isP2p: true });
    api?.listeners.get('participantLeft')?.({ id: 'x' });
    api?.listeners.get('readyToClose')?.();
    api?.listeners.get('errorOccurred')?.({ isFatal: false });
    expect(events.onJoined).toHaveBeenCalledOnce();
    expect(events.onPeerToPeer).toHaveBeenCalledWith(true);
    expect(events.onCounterpartLeft).toHaveBeenCalledOnce();
    expect(events.onLeft).toHaveBeenCalledOnce();
    expect(events.onFailed).not.toHaveBeenCalled();
    api?.listeners.get('errorOccurred')?.({ isFatal: true });
    expect(events.onFailed).toHaveBeenCalledOnce();

    unmount();
    expect(api?.commands).toEqual(['hangup']);
    expect(api?.disposed).toBe(true);
  });

  it('says it failed when the deployment’s script cannot be loaded', async () => {
    vi.restoreAllMocks();
    const append = document.head.append.bind(document.head);
    vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
      append(...nodes);
      for (const node of nodes) {
        if (node instanceof HTMLScriptElement) {
          queueMicrotask(() => node.dispatchEvent(new Event('error')));
        }
      }
    });
    const onFailed = vi.fn();
    render(
      <JitsiRoom
        session={{ ...JITSI, domain: 'down.jeiger.test' }}
        lang="en"
        title="Call"
        onJoined={vi.fn()}
        onPeerToPeer={vi.fn()}
        onCounterpartLeft={vi.fn()}
        onLeft={vi.fn()}
        onFailed={onFailed}
      />,
    );
    await waitFor(() => {
      expect(onFailed).toHaveBeenCalledOnce();
    });
  });
});

/* -------------------------------------------------------------- provider */

describe('CallProvider', () => {
  function mount(children: ReactNode = null): void {
    render(
      wrap(
        <CallProvider csrf="csrf" reportReasons={[]}>
          {children}
        </CallProvider>,
      ),
    );
  }

  it('listens on the calls stream only', () => {
    mount();
    expect(FakeEventSource.last?.url).toBe('/api/chat/stream?scope=calls');
  });

  it('rings, answers into the room, leaves it when the call ends, and reports quality once', async () => {
    mount();
    act(() => {
      FakeEventSource.last?.send('call:incoming', { call: call(), callerName: 'Ana' });
    });
    expect(await screen.findByRole('dialog', { name: 'Incoming voice call' })).toBeVisible();
    expect(screen.getByText('Ana is calling you.')).toBeVisible();

    acceptCall.mockResolvedValueOnce({ ok: true, data: session(active()) });
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByRole('dialog', { name: 'Voice call with Ana' })).toBeVisible();
    const form = acceptCall.mock.calls[0]?.[0] as FormData;
    expect([form.get('_csrf'), form.get('callId')]).toEqual(['csrf', CALL_ID]);
    await waitFor(() => {
      expect(apis).toHaveLength(1);
    });
    act(() => {
      apis[0]?.listeners.get('videoConferenceJoined')?.({});
    });
    expect(screen.getByTestId('call-status')).toHaveTextContent('Connected.');

    act(() => {
      FakeEventSource.last?.send('call:updated', {
        ...active(),
        status: 'ended',
        endReason: 'hung_up',
        endedAt: new Date(NOW + 125_000).toISOString(),
        durationSeconds: 125,
      });
    });
    expect(await screen.findByText('Call ended · 2:05')).toBeVisible();
    expect(apis[0]?.disposed).toBe(true);
    await waitFor(() => {
      expect(sendCallQuality).toHaveBeenCalledOnce();
    });
    const quality = sendCallQuality.mock.calls[0]?.[0] as FormData;
    expect(JSON.parse(String(quality.get('quality')))).toMatchObject({ relayed: null });

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(sendCallQuality).toHaveBeenCalledOnce();
  });

  it('joins when its own answer reaches the stream before the action returns', async () => {
    mount();
    act(() => {
      FakeEventSource.last?.send('call:incoming', { call: call(), callerName: 'Ana' });
    });
    await screen.findByRole('dialog', { name: 'Incoming voice call' });
    let release: (value: unknown) => void = () => undefined;
    acceptCall.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    act(() => {
      FakeEventSource.last?.send('call:updated', active());
    });
    // Still the sheet: the tab is waiting for its own answer, not dropping the call.
    expect(screen.getByRole('dialog', { name: 'Incoming voice call' })).toBeVisible();
    act(() => {
      release({ ok: true, data: session(active()) });
    });
    expect(await screen.findByRole('dialog', { name: 'Voice call with Ana' })).toBeVisible();
    await waitFor(() => {
      expect(apis).toHaveLength(1);
    });
  });

  it('hears an end that arrived while the answer was in flight', async () => {
    mount();
    act(() => {
      FakeEventSource.last?.send('call:incoming', { call: call(), callerName: 'Ana' });
    });
    await screen.findByRole('dialog', { name: 'Incoming voice call' });
    let release: (value: unknown) => void = () => undefined;
    acceptCall.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    act(() => {
      FakeEventSource.last?.send('call:updated', active());
      FakeEventSource.last?.send('call:updated', {
        ...active(),
        status: 'ended',
        endReason: 'hung_up',
        durationSeconds: 1,
      });
    });
    act(() => {
      release({ ok: true, data: session(active()) });
    });
    expect(await screen.findByText('Call ended · 0:01')).toBeVisible();
  });

  it('declines, and the sheet goes', async () => {
    mount();
    act(() => {
      FakeEventSource.last?.send('call:incoming', { call: call(), callerName: null });
    });
    expect(await screen.findByText('Someone is calling you.')).toBeVisible();
    declineCall.mockResolvedValueOnce({
      ok: true,
      data: call({ status: 'ended', endReason: 'declined' }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(declineCall).toHaveBeenCalledOnce();
    expect(acceptCall).not.toHaveBeenCalled();
  });

  it('drops the sheet when another device answers', async () => {
    mount();
    act(() => {
      FakeEventSource.last?.send('call:incoming', { call: call(), callerName: 'Ana' });
    });
    await screen.findByRole('dialog');
    act(() => {
      FakeEventSource.last?.send('call:updated', active());
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(apis).toHaveLength(0);
  });

  it('shows the ended call when an answer comes too late', async () => {
    mount();
    act(() => {
      FakeEventSource.last?.send('call:incoming', { call: call(), callerName: 'Ana' });
    });
    await screen.findByRole('dialog');
    acceptCall.mockResolvedValueOnce({
      ok: false,
      message: 'Not ringing.',
      fieldErrors: [],
      code: 'not_ringing',
      details: { call: JSON.stringify(call({ status: 'ended', endReason: 'cancelled' })) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(apis).toHaveLength(0);
  });
});

describe('CallProvider asks when the stream has gone quiet', () => {
  it('reads the call once the ring is past, and never presses anything to find out', async () => {
    const lapsed = call({ ringExpiresAt: new Date(Date.now() - 60_000).toISOString() });
    const fetchMock = vi.fn(async () =>
      Response.json({ ...lapsed, status: 'ended', endReason: 'missed' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(
      wrap(
        <CallProvider csrf="csrf" reportReasons={[]}>
          {null}
        </CallProvider>,
      ),
    );
    act(() => {
      FakeEventSource.last?.send('call:incoming', { call: lapsed, callerName: 'Ana' });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(fetchMock).toHaveBeenCalledWith(`/api/calls/${CALL_ID}`, { cache: 'no-store' });
    for (const press of [acceptCall, declineCall, endCall]) expect(press).not.toHaveBeenCalled();
  });
});

describe('CallButtons', () => {
  function mountButtons(video: boolean): void {
    render(
      wrap(
        <CallProvider csrf="csrf" reportReasons={[]}>
          <CallButtons conversationId={THREAD} counterpartName="Bo" video={video} />
        </CallProvider>,
      ),
    );
  }

  it('draws Video only where video is allowed, and names who is called', () => {
    mountButtons(false);
    expect(screen.getByRole('button', { name: 'Voice call Bo' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Video call Bo' })).toBeNull();
  });

  it('places a call and rings out until the answer', async () => {
    mountButtons(true);
    startCall.mockResolvedValueOnce({ ok: true, data: session(call({ media: 'video' })) });
    fireEvent.click(screen.getByRole('button', { name: 'Video call Bo' }));
    expect(await screen.findByRole('dialog', { name: 'Video call with Bo' })).toBeVisible();
    expect(screen.getByTestId('call-status')).toHaveTextContent('Ringing…');
    const form = startCall.mock.calls[0]?.[0] as FormData;
    expect([form.get('conversationId'), form.get('media')]).toEqual([THREAD, 'video']);
    // No room before the answer.
    expect(apis).toHaveLength(0);

    endCall.mockResolvedValueOnce({
      ok: true,
      data: call({ media: 'video', status: 'ended', endReason: 'cancelled' }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('You cancelled the call.')).toBeVisible();
  });

  it('words a refusal by its reason', async () => {
    mountButtons(true);
    startCall.mockResolvedValueOnce({
      ok: false,
      message: 'x',
      fieldErrors: [],
      code: 'no_reply',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Voice call Bo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You can call once they have written to you here.',
    );
  });
});

/* ------------------------------------------------------------- catalogue */

describe('the catalogues', () => {
  it('word every refusal and every outcome, in both languages', () => {
    for (const messages of [en, es]) {
      const calls = messages.calls as unknown as {
        refusal: Record<string, string>;
        ended: Record<string, string>;
        outcome: Record<string, string>;
      };
      for (const reason of [...CALL_REFUSALS, 'other']) {
        expect(calls.refusal[reason], reason).toBeTruthy();
      }
      for (const outcome of CALL_OUTCOMES) {
        expect(calls.ended[outcome], outcome).toBeTruthy();
        expect(calls.outcome[outcome], outcome).toBeTruthy();
      }
    }
    expect(Object.keys(es.calls)).toEqual(Object.keys(en.calls));
  });
});
