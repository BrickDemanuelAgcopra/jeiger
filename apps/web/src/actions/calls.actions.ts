'use server';

/**
 * Calls — the presses (`SOC-3`, feature map §19 "Call"; TASK-104b).
 *
 * | Action | API route | Answers |
 * |---|---|---|
 * | `startCall` | `POST /conversations/:id/calls` | `CallSession` (the Jitsi token) |
 * | `acceptCall` | `POST /calls/:id/accept` | `CallSession` |
 * | `declineCall` | `POST /calls/:id/decline` | `Call` |
 * | `endCall` | `POST /calls/:id/end` (`hung_up` or `failed`) | `Call` |
 * | `reportCall` | `POST /calls/:id/report` | `{ caseId, call }` |
 * | `sendCallQuality` | `POST /calls/:id/quality` | nothing (204) |
 *
 * Every one is called from `CallProvider` with a `FormData` it builds
 * (CSRF field included), not from a `<form action>`: a call is a press whose
 * answer the provider must hold — the session for the room, the moved call —
 * and nothing about it is a page that re-renders.
 *
 * ## The token goes to the browser, and only here
 *
 * The browser joins the Jitsi room itself, so it must hold the room token
 * start and accept answer. That is the token's whole purpose: one room, this
 * call, expiring at the call's cap (ADR-156 §2) — unlike the session's access
 * token, which never leaves the server. The session is parsed with the
 * contracts schema before it is handed on, so a shape this build does not
 * know is a refusal, not a room joined with `undefined`.
 *
 * ## A refusal is its reason
 *
 * `code` is `callRefusalOf(status, details.reason)` — the module's own word
 * (`no_reply`, `busy`, `flag`…), or the status's when it sent none (a 5xx
 * arrives reasonless, q680). The provider words it; this file does not.
 * A 409 carries the call as it now stands (`details.call`), returned as
 * `details.call` JSON so a refused accept can show the call already ended.
 */

import {
  CallQualityBodySchema,
  CallSchema,
  CallSessionSchema,
  IdSchema,
  StartCallBodySchema,
  callRefusalOf,
  type Call,
  type CallSession,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined) return failure('Please sign in first.', { code: 'unauthenticated' });
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(field(form, name));
  return parsed.success ? parsed.data : null;
}

const missing = (): ActionFailure =>
  failure('That call could not be found.', { code: 'not_found' });

/** The refusal as the provider words it: the reason, and the call when a 409 sent one. */
function refusalFrom(error: unknown): ActionFailure {
  if (!(error instanceof ApiError)) {
    return failure('The call could not be reached. Check your connection.', { code: 'other' });
  }
  const code = callRefusalOf(error.status, error.denyReason);
  const call = CallSchema.safeParse(error.envelope.details?.['call']);
  return failure(error.envelope.message, {
    code,
    fieldErrors: error.fieldErrors,
    ...(call.success ? { details: { call: JSON.stringify(call.data) } } : {}),
  });
}

async function send<T>(
  token: string,
  path: string,
  schema: z.ZodType<T>,
  body: unknown = {},
): Promise<ActionResult<T>> {
  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      method: 'POST',
      path,
      body,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refusalFrom(error);
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    return failure('The call answered in a way this app does not recognise.', { code: 'other' });
  }
  return success(parsed.data);
}

const callPath = (callId: string, act: string): string =>
  `/calls/${encodeURIComponent(callId)}/${act}`;

/** Ring the other person in a two-person thread. `media` is `audio` or `video`. */
export async function startCall(form: FormData): Promise<ActionResult<CallSession>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const conversationId = idOf(form, 'conversationId');
  if (conversationId === null) {
    return failure('That conversation could not be found.', { code: 'not_found' });
  }
  const body = StartCallBodySchema.safeParse({ media: field(form, 'media') });
  if (!body.success) return failure('Choose a voice or a video call.', { code: 'invalid' });

  return send(
    guarded.token,
    `/conversations/${encodeURIComponent(conversationId)}/calls`,
    CallSessionSchema,
    body.data,
  );
}

/** Answer a ringing call. */
export async function acceptCall(form: FormData): Promise<ActionResult<CallSession>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const callId = idOf(form, 'callId');
  if (callId === null) return missing();
  return send(guarded.token, callPath(callId, 'accept'), CallSessionSchema);
}

/** Say no to a ringing call. */
export async function declineCall(form: FormData): Promise<ActionResult<Call>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const callId = idOf(form, 'callId');
  if (callId === null) return missing();
  return send(guarded.token, callPath(callId, 'decline'), CallSchema);
}

/**
 * Hang up — or cancel a ring that is still going. `reason: failed` is a
 * connection to the room that never came up or dropped.
 */
export async function endCall(form: FormData): Promise<ActionResult<Call>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const callId = idOf(form, 'callId');
  if (callId === null) return missing();
  const reason = field(form, 'reason') === 'failed' ? 'failed' : 'hung_up';
  return send(guarded.token, callPath(callId, 'end'), CallSchema, { reason });
}

const ReportAnswerSchema = z.object({ caseId: IdSchema, call: CallSchema }).strict();

/**
 * Report the call to Trust & Safety, which ends it if it is still going.
 * `reason` is a `report_reasons` key; the note is required when the reason
 * says so, or when the catalogue is empty and `other` is all there is.
 */
export async function reportCall(form: FormData): Promise<ActionResult<Call>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const callId = idOf(form, 'callId');
  if (callId === null) return missing();
  const reason = field(form, 'reason');
  if (reason.length === 0 || reason.length > 120) {
    return failure('Choose why you are reporting this call.', {
      code: 'invalid',
      fieldErrors: [{ path: 'reason', code: 'required', message: 'Choose a reason.' }],
    });
  }
  const note = field(form, 'note');
  if (note.length > 2_000) {
    return failure('Keep the note under 2,000 characters.', {
      code: 'invalid',
      fieldErrors: [{ path: 'note', code: 'too_long', message: 'Shorten the note.' }],
    });
  }
  const answer = await send(guarded.token, callPath(callId, 'report'), ReportAnswerSchema, {
    reason,
    ...(note.length > 0 ? { note } : {}),
  });
  return answer.ok ? success(answer.data.call) : answer;
}

/**
 * This party's own measurement at hang-up (`callQualityOf`). Best effort: a
 * call that is over has nothing to refuse the person with, so the provider
 * ignores the answer.
 */
export async function sendCallQuality(form: FormData): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const callId = idOf(form, 'callId');
  if (callId === null) return missing();
  let raw: unknown;
  try {
    raw = JSON.parse(field(form, 'quality'));
  } catch {
    return failure('Nothing to report.', { code: 'invalid' });
  }
  const body = CallQualityBodySchema.safeParse(raw);
  if (!body.success) return failure('Nothing to report.', { code: 'invalid' });

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: callPath(callId, 'quality'),
      body: body.data,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refusalFrom(error);
  }
  return success(null);
}
