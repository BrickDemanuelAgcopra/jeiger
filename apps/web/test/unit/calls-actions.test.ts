/**
 * TASK-104b's Server Actions at their seams (`actions/calls.actions.ts`; `SOC-3`).
 *
 * - Each action calls exactly its route with exactly its body.
 * - Start and accept hand back the session **parsed** — a shape this build
 *   does not know is a refusal, never a room joined with `undefined`.
 * - A refusal keeps the module's reason as `code` (`no_reply`, `busy`…), the
 *   status's word when it sent none (a 503 is `unavailable`), and a 409's
 *   call as `details.call`, which is how a late accept shows the ended call.
 * - A report with no reason, or a quality body outside the schema, sends
 *   nothing; nothing at all is sent without the CSRF check.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();

vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: (...args: unknown[]) => assertCsrf(...args),
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const { acceptCall, declineCall, endCall, reportCall, sendCallQuality, startCall } =
  await import('@/actions/calls.actions');
const { CsrfError } = await import('@/lib/server/csrf');

const CALL_ID = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f01';
const THREAD = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f03';
const AT = '2026-10-03T12:00:00.000Z';

const CALL = {
  id: CALL_ID,
  conversationId: THREAD,
  callerId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f04',
  calleeId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f05',
  media: 'audio',
  status: 'ringing',
  endReason: null,
  startedAt: AT,
  ringExpiresAt: AT,
  answeredAt: null,
  endsBy: null,
  endedAt: null,
  durationSeconds: null,
};

const SESSION = {
  call: CALL,
  jitsi: {
    domain: 'meet.jeiger.test',
    roomName: `jeiger-${CALL_ID}`,
    jwt: 'room-token',
    url: `https://meet.jeiger.test/jeiger-${CALL_ID}?jwt=room-token`,
    p2p: false,
    startAudioOnly: true,
  },
  credentialsExpireAt: AT,
};

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

function refusal(status: number, details: Record<string, unknown> = {}, message = 'No.') {
  return new ApiError(status, {
    code: 'forbidden',
    message,
    fieldErrors: [],
    details,
  } as never);
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
});

describe('the routes', () => {
  it('starts a call on the thread with its media and answers the parsed session', async () => {
    apiFetch.mockResolvedValueOnce(SESSION);
    const result = await startCall(form({ conversationId: THREAD, media: 'audio' }));
    expect(result).toEqual({ ok: true, data: SESSION });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/conversations/${THREAD}/calls`,
        body: { media: 'audio' },
        accessToken: 'token',
      }),
    );
  });

  it('accepts, declines and ends on the call’s own routes', async () => {
    apiFetch.mockResolvedValueOnce(SESSION);
    expect((await acceptCall(form({ callId: CALL_ID }))).ok).toBe(true);
    apiFetch.mockResolvedValueOnce({ ...CALL, status: 'ended', endReason: 'declined' });
    expect((await declineCall(form({ callId: CALL_ID }))).ok).toBe(true);
    apiFetch.mockResolvedValueOnce({ ...CALL, status: 'ended', endReason: 'cancelled' });
    expect((await endCall(form({ callId: CALL_ID }))).ok).toBe(true);
    apiFetch.mockResolvedValueOnce({ ...CALL, status: 'ended', endReason: 'cancelled' });
    expect((await endCall(form({ callId: CALL_ID, reason: 'failed' }))).ok).toBe(true);

    expect(apiFetch.mock.calls.map(([options]) => [options.path, options.body])).toEqual([
      [`/calls/${CALL_ID}/accept`, {}],
      [`/calls/${CALL_ID}/decline`, {}],
      [`/calls/${CALL_ID}/end`, { reason: 'hung_up' }],
      [`/calls/${CALL_ID}/end`, { reason: 'failed' }],
    ]);
  });

  it('reports with the reason and the note, and answers the call it ended', async () => {
    const reported = { ...CALL, status: 'ended', endReason: 'reported' };
    apiFetch.mockResolvedValueOnce({ caseId: THREAD, call: reported });
    const result = await reportCall(form({ callId: CALL_ID, reason: 'other', note: 'Abusive.' }));
    expect(result).toEqual({ ok: true, data: reported });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/calls/${CALL_ID}/report`,
        body: { reason: 'other', note: 'Abusive.' },
      }),
    );
  });

  it('posts a quality summary inside the schema, and nothing outside it', async () => {
    apiFetch.mockResolvedValueOnce(undefined);
    const quality = JSON.stringify({ setupMs: 1_500, relayed: true });
    expect(await sendCallQuality(form({ callId: CALL_ID, quality }))).toEqual({
      ok: true,
      data: null,
    });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/calls/${CALL_ID}/quality`,
        body: { setupMs: 1_500, relayed: true },
      }),
    );

    apiFetch.mockReset();
    for (const bad of ['{"setupMs":-1}', '{"rogue":1}', 'not json']) {
      expect((await sendCallQuality(form({ callId: CALL_ID, quality: bad }))).ok).toBe(false);
    }
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('what is refused before anything is sent', () => {
  it('sends nothing without the CSRF check, a valid id, a media or a reason', async () => {
    assertCsrf.mockImplementationOnce(() => {
      throw new CsrfError('Refresh the page.');
    });
    expect(await startCall(form({ conversationId: THREAD, media: 'audio' }))).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect((await startCall(form({ conversationId: 'nope', media: 'audio' }))).ok).toBe(false);
    expect((await startCall(form({ conversationId: THREAD, media: 'screen' }))).ok).toBe(false);
    expect((await acceptCall(form({ callId: '../admin' }))).ok).toBe(false);
    expect(await reportCall(form({ callId: CALL_ID, reason: '' }))).toMatchObject({
      ok: false,
      fieldErrors: [expect.objectContaining({ path: 'reason' })],
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('a refusal', () => {
  it('keeps the module’s reason as the code', async () => {
    for (const reason of ['no_reply', 'blocked', 'flag', 'video_off', 'locked'] as const) {
      apiFetch.mockRejectedValueOnce(refusal(403, { reason }));
      expect(await startCall(form({ conversationId: THREAD, media: 'video' }))).toMatchObject({
        ok: false,
        code: reason,
      });
    }
    apiFetch.mockRejectedValueOnce(refusal(409, { reason: 'busy' }));
    expect(await startCall(form({ conversationId: THREAD, media: 'audio' }))).toMatchObject({
      code: 'busy',
    });
  });

  it('words a reasonless status by the status alone', async () => {
    apiFetch.mockRejectedValueOnce(refusal(503));
    expect(await startCall(form({ conversationId: THREAD, media: 'audio' }))).toMatchObject({
      code: 'unavailable',
    });
    apiFetch.mockRejectedValueOnce(refusal(404));
    expect(await acceptCall(form({ callId: CALL_ID }))).toMatchObject({ code: 'not_found' });
    apiFetch.mockRejectedValueOnce(new Error('socket hang up'));
    expect(await acceptCall(form({ callId: CALL_ID }))).toMatchObject({ code: 'other' });
  });

  it('carries the call a 409 sent, so a late answer shows the call as it ended', async () => {
    const missed = { ...CALL, status: 'ended', endReason: 'missed', endedAt: AT };
    apiFetch.mockRejectedValueOnce(refusal(409, { reason: 'not_ringing', call: missed }));
    const result = await acceptCall(form({ callId: CALL_ID }));
    expect(result).toMatchObject({ ok: false, code: 'not_ringing' });
    expect(result.ok ? null : JSON.parse(result.details?.['call'] ?? 'null')).toEqual(missed);
  });

  it('refuses a session in a shape this build does not know', async () => {
    apiFetch.mockResolvedValueOnce({ ...SESSION, jitsi: { ...SESSION.jitsi, jwt: undefined } });
    expect(await acceptCall(form({ callId: CALL_ID }))).toMatchObject({ ok: false, code: 'other' });
  });
});
