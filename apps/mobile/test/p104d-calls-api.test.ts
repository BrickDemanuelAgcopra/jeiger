/**
 * Calls on the phone — the API layer, the socket frames, the room page and the
 * history rows (TASK-104d, `SOC-3`).
 *
 * What is proved here rather than on a device: every press goes to TASK-104a's
 * route with the body it takes, and every answer is **parsed** with the
 * contracts schema; a refusal is worded by **reason** (`callRefusalOf`), a 409
 * carries the call as it stands, and no answer at all is `other`; availability,
 * a read, the name and the report catalogue never throw; a stale history cursor
 * is a value; `call:*` frames are parsed, never cast; the room page holds the
 * session as inert data (nothing in a token can close its `<script>`), asks
 * Jitsi for what the web asks (`jitsiConfigOverwrite`), and the app follows
 * only the deployment's own origin; the history reads each call from this
 * person's side; and every refusal and outcome has a sentence.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  CALL_OUTCOMES,
  CALL_REFUSALS,
  jitsiConfigOverwrite,
  type Call,
  type CallSession,
  type ErrorEnvelope,
} from '@jeiger/contracts';
import type { StandardSchemaV1 } from '@jeiger/contracts';

const mockAnswer = jest.fn();
const mockApiVoid = jest.fn();
/*
 * `api` runs the real schema over whatever the test answers, so a test that
 * answers a wrong shape proves the parse rather than a cast.
 */
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return {
    ...actual,
    api: async (request: unknown, schema: StandardSchemaV1) => {
      const value: unknown = await mockAnswer(request);
      const result = await schema['~standard'].validate(value);
      if (result.issues !== undefined) throw new Error('The answer did not parse.');
      return result.value;
    },
    apiVoid: (...args: unknown[]) => mockApiVoid(...args),
  };
});

import { ApiError, NetworkError } from '@/lib/api/client';
import {
  CallRefusalError,
  acceptCall,
  callAvailability,
  callHistory,
  callRefusalFrom,
  callReportReasons,
  callerName,
  declineCall,
  endCall,
  readCall,
  reportCall,
  sendCallQuality,
  startCall,
} from '@/lib/api/calls';
import { appendCalls, callHistoryRows, counterpartIdsOf } from '@/lib/call-history';
import { CALL_ENDED_COPY, CALL_OUTCOME_COPY, CALL_REFUSAL_COPY } from '@/lib/call-copy';
import { parseCall } from '@/lib/chat-socket';
import { jitsiRoomHtml, parseRoomMessage, roomMayLoad, roomOrigin } from '@/lib/jitsi-room';

const CALL_ID = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f01';
const THREAD = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f03';
const CALLER = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f04';
const CALLEE = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f05';
const AT = '2026-10-03T12:00:00.000Z';

function call(overrides: Partial<Call> = {}): Call {
  return {
    id: CALL_ID,
    conversationId: THREAD,
    callerId: CALLER,
    calleeId: CALLEE,
    media: 'video',
    status: 'ringing',
    endReason: null,
    startedAt: AT,
    ringExpiresAt: '2026-10-03T12:00:45.000Z',
    answeredAt: null,
    endsBy: null,
    endedAt: null,
    durationSeconds: null,
    ...overrides,
  };
}

const SESSION: CallSession = {
  call: call(),
  jitsi: {
    domain: 'meet.jeiger.test',
    roomName: `jeiger-${CALL_ID}`,
    jwt: 'aaa.bbb.ccc',
    url: `https://meet.jeiger.test/jeiger-${CALL_ID}?jwt=aaa.bbb.ccc`,
    p2p: false,
    startAudioOnly: true,
  },
  credentialsExpireAt: '2026-10-03T13:00:00.000Z',
};

function refusal(status: number, reason?: string, details: Record<string, unknown> = {}): ApiError {
  return new ApiError(status, {
    code: status === 409 ? 'conflict' : 'forbidden',
    message: 'Refused.',
    fieldErrors: [],
    details: { ...details, ...(reason === undefined ? {} : { reason }) },
  } as ErrorEnvelope);
}

beforeEach(() => {
  mockAnswer.mockReset();
  mockApiVoid.mockReset();
});

describe('the presses', () => {
  it('rings a thread with the media, and answers the parsed session', async () => {
    mockAnswer.mockResolvedValueOnce(SESSION);
    await expect(startCall(THREAD, 'audio')).resolves.toEqual(SESSION);
    expect(mockAnswer).toHaveBeenCalledWith({
      method: 'POST',
      path: `/conversations/${THREAD}/calls`,
      body: { media: 'audio' },
    });
  });

  it('accepts, declines and ends on the call’s own routes', async () => {
    mockAnswer.mockResolvedValueOnce(SESSION);
    await acceptCall(CALL_ID);
    mockAnswer.mockResolvedValueOnce(call({ status: 'ended', endReason: 'declined' }));
    await declineCall(CALL_ID);
    mockAnswer.mockResolvedValueOnce(call({ status: 'ended', endReason: 'failed' }));
    await endCall(CALL_ID, 'failed');
    expect(mockAnswer.mock.calls.map(([request]) => request)).toEqual([
      { method: 'POST', path: `/calls/${CALL_ID}/accept` },
      { method: 'POST', path: `/calls/${CALL_ID}/decline` },
      { method: 'POST', path: `/calls/${CALL_ID}/end`, body: { reason: 'failed' } },
    ]);
  });

  it('reports with the reason, a note only when there is one, and answers the call', async () => {
    const reported = call({ status: 'ended', endReason: 'reported' });
    mockAnswer.mockResolvedValue({ caseId: 'case-1', call: reported });
    await expect(reportCall(CALL_ID, { reason: 'other', note: '  rude  ' })).resolves.toEqual(
      reported,
    );
    await reportCall(CALL_ID, { reason: 'spam', note: '   ' });
    expect(mockAnswer.mock.calls.map(([request]) => request)).toEqual([
      { method: 'POST', path: `/calls/${CALL_ID}/report`, body: { reason: 'other', note: 'rude' } },
      { method: 'POST', path: `/calls/${CALL_ID}/report`, body: { reason: 'spam' } },
    ]);
  });

  it('refuses an answer of the wrong shape rather than casting it', async () => {
    mockAnswer.mockResolvedValueOnce({ call: call() });
    await expect(startCall(THREAD, 'video')).rejects.toBeInstanceOf(CallRefusalError);
  });

  it('words a refusal by its reason, and follows the call a 409 carried', async () => {
    const ended = call({ status: 'ended', endReason: 'cancelled' });
    mockAnswer.mockRejectedValueOnce(refusal(409, 'call_ended', { call: ended }));
    const caught = await acceptCall(CALL_ID).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(CallRefusalError);
    expect((caught as CallRefusalError).problem).toBe('call_ended');
    expect((caught as CallRefusalError).call).toEqual(ended);

    mockAnswer.mockRejectedValueOnce(refusal(403, 'no_reply'));
    await expect(startCall(THREAD, 'audio')).rejects.toMatchObject({
      problem: 'no_reply',
      call: null,
    });
  });

  it('reads the status when no reason was sent, and `other` for no answer at all', () => {
    expect(callRefusalFrom(refusal(404)).problem).toBe('not_found');
    expect(callRefusalFrom(refusal(503)).problem).toBe('unavailable');
    expect(callRefusalFrom(refusal(403, 'not-a-reason')).problem).toBe('other');
    expect(callRefusalFrom(new NetworkError()).problem).toBe('other');
    expect(callRefusalFrom(new Error('boom')).problem).toBe('other');
    // A 409 whose `call` does not parse carries none.
    expect(callRefusalFrom(refusal(409, 'busy', { call: { id: 'x' } })).call).toBeNull();
  });

  it('posts the quality summary, and drops a failure', async () => {
    mockApiVoid.mockRejectedValueOnce(new NetworkError());
    await expect(sendCallQuality(CALL_ID, { setupMs: 900, relayed: true })).resolves.toBe(
      undefined,
    );
    expect(mockApiVoid).toHaveBeenCalledWith({
      method: 'POST',
      path: `/calls/${CALL_ID}/quality`,
      body: { setupMs: 900, relayed: true },
    });
  });
});

describe('the reads that never fail a screen', () => {
  it('answers availability, or null for anything else', async () => {
    const open = {
      available: true,
      reason: null,
      video: false,
      limits: { ringTimeoutSeconds: 45, maxDurationMinutes: 60, perDay: null, usedToday: 0 },
    };
    mockAnswer.mockResolvedValueOnce(open);
    await expect(callAvailability()).resolves.toEqual(open);
    mockAnswer.mockResolvedValueOnce({ available: true });
    await expect(callAvailability()).resolves.toBeNull();
    mockAnswer.mockRejectedValueOnce(new NetworkError());
    await expect(callAvailability()).resolves.toBeNull();
  });

  it('reads a call by id, or null', async () => {
    mockAnswer.mockResolvedValueOnce(call());
    await expect(readCall(CALL_ID)).resolves.toEqual(call());
    expect(mockAnswer).toHaveBeenLastCalledWith({ path: `/calls/${CALL_ID}` });
    mockAnswer.mockRejectedValueOnce(refusal(404));
    await expect(readCall(CALL_ID)).resolves.toBeNull();
  });

  it('reads the history by cursor; a stale cursor is null, anything worse throws', async () => {
    mockAnswer.mockResolvedValueOnce({ items: [call()], nextCursor: 'next' });
    await expect(callHistory({ cursor: 'c1' })).resolves.toEqual({
      items: [call()],
      nextCursor: 'next',
    });
    expect(mockAnswer).toHaveBeenLastCalledWith({ path: '/me/calls?limit=30&cursor=c1' });
    mockAnswer.mockRejectedValueOnce(refusal(400));
    await expect(callHistory({ cursor: 'old' })).resolves.toBeNull();
    mockAnswer.mockRejectedValueOnce(refusal(500));
    await expect(callHistory()).rejects.toBeInstanceOf(ApiError);
  });

  it('names a person, or null when the profile is hidden', async () => {
    mockAnswer.mockResolvedValueOnce({ displayName: 'Ana', bio: 'x' });
    await expect(callerName(CALLER)).resolves.toBe('Ana');
    expect(mockAnswer).toHaveBeenLastCalledWith({ path: `/profiles/${CALLER}` });
    mockAnswer.mockRejectedValueOnce(refusal(404));
    await expect(callerName(CALLER)).resolves.toBeNull();
  });

  it('reads the call report reasons, and an empty list on failure', async () => {
    mockAnswer.mockResolvedValueOnce({
      items: [{ key: 'abuse', label: 'Abuse', requiresNote: false, sort: 1 }],
    });
    await expect(callReportReasons()).resolves.toEqual([
      { key: 'abuse', label: 'Abuse', requiresNote: false },
    ]);
    expect(mockAnswer).toHaveBeenLastCalledWith({ path: '/report-reasons?entityType=call' });
    mockAnswer.mockRejectedValueOnce(new NetworkError());
    await expect(callReportReasons()).resolves.toEqual([]);
  });
});

describe('the socket frames', () => {
  it('parses a call, and drops anything else', () => {
    expect(parseCall(call())).toEqual(call());
    expect(parseCall({ ...call(), extra: 1 })).toBeNull();
    expect(parseCall({ call: call(), callerName: 'Ana' })).toBeNull();
    expect(parseCall(null)).toBeNull();
  });
});

/** The JSON literal the room page's script is built around, read back. */
function settingsOf(page: string): Record<string, unknown> {
  const match = /var settings = (.*);\n/u.exec(page);
  return JSON.parse(match?.[1] ?? 'null') as Record<string, unknown>;
}

describe('the room page', () => {
  const html = jitsiRoomHtml(SESSION.jitsi, { lang: 'es', background: 'rgb(1, 2, 3)' });

  it('loads the deployment’s own script and builds the room the web builds', () => {
    expect(settingsOf(html)).toEqual({
      script: 'https://meet.jeiger.test/external_api.js',
      domain: 'meet.jeiger.test',
      options: {
        roomName: `jeiger-${CALL_ID}`,
        jwt: 'aaa.bbb.ccc',
        width: '100%',
        height: '100%',
        lang: 'es',
        configOverwrite: jitsiConfigOverwrite(SESSION.jitsi),
      },
    });
    for (const event of [
      'videoConferenceJoined',
      'p2pStatusChanged',
      'participantLeft',
      'readyToClose',
      'errorOccurred',
    ]) {
      expect(html).toContain(`'${event}'`);
    }
    expect(roomOrigin(SESSION.jitsi)).toBe('https://meet.jeiger.test');
  });

  it('holds every value as data: nothing in a field can close the script', () => {
    const hostile = jitsiRoomHtml(
      { ...SESSION.jitsi, jwt: '</script><script>alert(1)</script>\u2028' },
      { lang: 'en', background: '</style>' },
    );
    expect(hostile.match(/<\/script>/gu)).toHaveLength(1);
    expect(hostile).not.toContain('\u2028');
    expect((settingsOf(hostile)['options'] as { jwt: string }).jwt).toBe(
      '</script><script>alert(1)</script>\u2028',
    );
  });

  it('follows only the deployment’s own origin', () => {
    expect(roomMayLoad('about:blank', SESSION.jitsi)).toBe(true);
    expect(roomMayLoad('https://meet.jeiger.test', SESSION.jitsi)).toBe(true);
    expect(roomMayLoad(`https://meet.jeiger.test/jeiger-${CALL_ID}#x`, SESSION.jitsi)).toBe(true);
    expect(roomMayLoad('https://meet.jeiger.test.evil.example/', SESSION.jitsi)).toBe(false);
    expect(roomMayLoad('http://meet.jeiger.test/', SESSION.jitsi)).toBe(false);
    expect(roomMayLoad('https://jitsi.org/download', SESSION.jitsi)).toBe(false);
    expect(roomMayLoad('org.jitsi.meet://meet.jeiger.test/x', SESSION.jitsi)).toBe(false);
  });

  it('reads the five messages, and nothing else', () => {
    expect(parseRoomMessage('{"type":"joined"}')).toEqual({ type: 'joined' });
    expect(parseRoomMessage('{"type":"peer_to_peer","on":true}')).toEqual({
      type: 'peer_to_peer',
      on: true,
    });
    expect(parseRoomMessage('{"type":"counterpart_left"}')).toEqual({ type: 'counterpart_left' });
    expect(parseRoomMessage('{"type":"left"}')).toEqual({ type: 'left' });
    expect(parseRoomMessage('{"type":"failed"}')).toEqual({ type: 'failed' });
    expect(parseRoomMessage('{"type":"peer_to_peer"}')).toBeNull();
    expect(parseRoomMessage('{"type":"joined","x":1}')).toBeNull();
    expect(parseRoomMessage('not json')).toBeNull();
  });
});

describe('the history', () => {
  const names = new Map<string, string | null>([[CALLER, 'Ana']]);

  it('reads each call from the viewer’s side', () => {
    const rows = callHistoryRows(
      [
        call({
          status: 'ended',
          endReason: 'hung_up',
          answeredAt: AT,
          durationSeconds: 725,
        }),
        call({ id: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f11', status: 'ended', endReason: 'missed' }),
        call({
          id: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f12',
          media: 'audio',
          callerId: null,
          status: 'ended',
          endReason: 'cancelled',
        }),
      ],
      CALLEE,
      names,
    );
    expect(rows.map(({ name, summary, missed }) => ({ name, summary, missed }))).toEqual([
      { name: 'Ana', summary: 'Incoming video call · 12:05', missed: false },
      { name: 'Ana', summary: 'Incoming video call · Missed', missed: true },
      { name: 'Someone', summary: 'Incoming voice call · Missed', missed: true },
    ]);
    // The caller's side of the same missed ring.
    expect(
      callHistoryRows([call({ status: 'ended', endReason: 'missed' })], CALLER, new Map())[0]
        ?.summary,
    ).toBe('Outgoing video call · No answer');
    // A call the viewer is not in is no row.
    expect(callHistoryRows([call()], 'somebody-else', names)).toEqual([]);
  });

  it('asks each name once, and joins pages without repeating a call', () => {
    expect(counterpartIdsOf([call(), call({ id: 'b' }), call({ callerId: null })], CALLEE)).toEqual(
      [CALLER],
    );
    const second = call({ id: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f13' });
    expect(appendCalls([call()], [call(), second]).map(({ id }) => id)).toEqual([
      CALL_ID,
      second.id,
    ]);
  });
});

describe('the words', () => {
  it('has a sentence of its own for every refusal and every ending', () => {
    const sentences = new Set<string>();
    for (const reason of [...CALL_REFUSALS, 'other' as const]) {
      const sentence = CALL_REFUSAL_COPY[reason];
      expect(sentence.length).toBeGreaterThan(10);
      sentences.add(sentence);
    }
    expect(sentences.size).toBe(CALL_REFUSALS.length + 1);
    for (const outcome of CALL_OUTCOMES) {
      expect(CALL_OUTCOME_COPY[outcome].length).toBeGreaterThan(0);
      expect(CALL_ENDED_COPY[outcome]('Ana').length).toBeGreaterThan(0);
    }
  });

  it('has a screen file for the history (q687: typed routes are not checked in CI)', () => {
    expect(existsSync(join(__dirname, '..', 'app', 'messages', 'calls.tsx'))).toBe(true);
  });
});
