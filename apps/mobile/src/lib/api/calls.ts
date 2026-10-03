/**
 * Calls — the phone's reads and presses (`SOC-3`, feature map §19 "Voice &
 * video calls"; TASK-104d over TASK-104a's routes, the twin of the web's
 * `lib/server/calls.ts` and `actions/calls.actions.ts`).
 *
 * | Function | API route | Answers |
 * |---|---|---|
 * | {@link callAvailability} | `GET /calls/availability` | `CallAvailability`, or `null` |
 * | {@link startCall} | `POST /conversations/:id/calls` | `CallSession` (the Jitsi token) |
 * | {@link acceptCall} | `POST /calls/:id/accept` | `CallSession` |
 * | {@link declineCall} | `POST /calls/:id/decline` | `Call` |
 * | {@link endCall} | `POST /calls/:id/end` (`hung_up` or `failed`) | `Call` |
 * | {@link reportCall} | `POST /calls/:id/report` | `{ caseId, call }` |
 * | {@link sendCallQuality} | `POST /calls/:id/quality` | nothing (204) |
 * | {@link readCall} | `GET /calls/:id` | `Call`, or `null` |
 * | {@link callHistory} | `GET /me/calls` | `CallPage`, or `null` for a stale cursor |
 * | {@link callerName} | `GET /profiles/:userId` | the display name, or `null` |
 * | {@link callReportReasons} | `GET /report-reasons?entityType=call` | the catalogue (ships empty) |
 *
 * ## Availability never fails a screen
 *
 * The root layout asks it to decide whether to listen for rings at all, and a
 * thread asks it to decide whether to draw Call. An API that is down, a
 * session that lapsed or a shape this build does not know all answer `null`,
 * which every caller treats as "no calls here" — the one answer that cannot
 * ring somebody into a broken screen.
 *
 * ## A press throws a `CallRefusalError`
 *
 * Every refusal is worded by **reason**, never by the API's sentence:
 * `callRefusalOf(status, details.reason)` — the module's own word whenever it
 * names one, the status's otherwise. A 409 carries the call as it now stands
 * (`details.call`), parsed here, so "it already ended" moves the screen to the
 * ended call rather than leaving it on a ring that no longer exists. No answer
 * at all is `other`: the sentence for it says to try again.
 *
 * ## A session is never read
 *
 * Start and accept are the only routes that answer a Jitsi token (ADR-156 §2),
 * so the token reaches the phone only through the press that asked for it,
 * held in memory by the call screen and never written anywhere.
 */

import {
  CallAvailabilitySchema,
  CallPageSchema,
  CallSchema,
  CallSessionSchema,
  callRefusalOf,
  type Call,
  type CallAvailability,
  type CallMedia,
  type CallPage,
  type CallProblem,
  type CallQualityBody,
  type CallSession,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, api, apiVoid, query } from './client';

/** A press the API refused, by reason, with the call a 409 carried. */
export class CallRefusalError extends Error {
  constructor(
    readonly problem: CallProblem,
    /** The call as it now stands, when the refusal sent it. */
    readonly call: Call | null,
  ) {
    super(`The call act was refused: ${problem}.`);
    this.name = 'CallRefusalError';
  }
}

/** Which refusal a caught error is. Anything that is not an API answer is `other`. */
export function callRefusalFrom(caught: unknown): CallRefusalError {
  if (caught instanceof CallRefusalError) return caught;
  if (!(caught instanceof ApiError)) return new CallRefusalError('other', null);
  const problem = callRefusalOf(caught.status, caught.denyReason);
  const call = CallSchema.safeParse(caught.envelope.details?.['call']);
  return new CallRefusalError(problem, call.success ? call.data : null);
}

async function press<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (caught) {
    throw callRefusalFrom(caught);
  }
}

const callPath = (callId: string, act?: string): string =>
  `/calls/${encodeURIComponent(callId)}${act === undefined ? '' : `/${act}`}`;

/** Whether calling is open to this person, here; `null` when it cannot be told. */
export async function callAvailability(): Promise<CallAvailability | null> {
  try {
    return await api({ path: '/calls/availability' }, CallAvailabilitySchema);
  } catch {
    return null;
  }
}

/** Ring the other person in a two-person conversation. */
export async function startCall(conversationId: string, media: CallMedia): Promise<CallSession> {
  return press(async () =>
    api(
      {
        method: 'POST',
        path: `/conversations/${encodeURIComponent(conversationId)}/calls`,
        body: { media },
      },
      CallSessionSchema,
    ),
  );
}

/** Answer a ringing call (the callee only). */
export async function acceptCall(callId: string): Promise<CallSession> {
  return press(async () =>
    api({ method: 'POST', path: callPath(callId, 'accept') }, CallSessionSchema),
  );
}

/** Say no to a ringing call. */
export async function declineCall(callId: string): Promise<Call> {
  return press(async () => api({ method: 'POST', path: callPath(callId, 'decline') }, CallSchema));
}

/**
 * Hang up, or give up ringing. `failed` is a room that never came up or
 * dropped for good — the history's "Couldn't connect".
 */
export async function endCall(callId: string, reason: 'hung_up' | 'failed'): Promise<Call> {
  return press(async () =>
    api({ method: 'POST', path: callPath(callId, 'end'), body: { reason } }, CallSchema),
  );
}

const ReportAnswerSchema = z.object({ caseId: z.string(), call: CallSchema }).strict();

/** Report the call to Trust & Safety, which ends it if it is still going. */
export async function reportCall(
  callId: string,
  input: { readonly reason: string; readonly note: string },
): Promise<Call> {
  const note = input.note.trim();
  const answer = await press(async () =>
    api(
      {
        method: 'POST',
        path: callPath(callId, 'report'),
        body: { reason: input.reason, ...(note === '' ? {} : { note }) },
      },
      ReportAnswerSchema,
    ),
  );
  return answer.call;
}

/** The quality summary for a call this phone joined. Best effort: a failure is dropped. */
export async function sendCallQuality(callId: string, quality: CallQualityBody): Promise<void> {
  try {
    await apiVoid({ method: 'POST', path: callPath(callId, 'quality'), body: quality });
  } catch {
    // A summary nobody stored changes nothing a person sees (q1059).
  }
}

/** Read the call as it now stands; `null` when it cannot be told. A read, never a press. */
export async function readCall(callId: string): Promise<Call | null> {
  try {
    return await api({ path: callPath(callId) }, CallSchema);
  } catch {
    return null;
  }
}

/**
 * One page of the viewer's own calls, newest first; `null` when the API
 * refused the page (a stale cursor answers 400).
 */
export async function callHistory(
  options: { readonly cursor?: string; readonly limit?: number } = {},
): Promise<CallPage | null> {
  try {
    return await api(
      {
        path: `/me/calls${query({ limit: options.limit ?? 30, cursor: options.cursor })}`,
      },
      CallPageSchema,
    );
  } catch (caught) {
    if (caught instanceof ApiError && (caught.status === 400 || caught.status === 404)) {
      return null;
    }
    throw caught;
  }
}

const ProfileNameSchema = z.looseObject({ displayName: z.string().min(1) });

/** A person's display name for the ring and the history, or `null` (hidden, erased). */
export async function callerName(userId: string): Promise<string | null> {
  try {
    const profile = await api(
      { path: `/profiles/${encodeURIComponent(userId)}` },
      ProfileNameSchema,
    );
    return profile.displayName;
  } catch {
    return null;
  }
}

/** A catalogued report reason for `call`. */
export interface CallReportReason {
  readonly key: string;
  readonly label: string;
  readonly requiresNote: boolean;
}

/**
 * `GET /report-reasons?entityType=call`. **Ships empty**, and then the form
 * files `other` with a required note. A failed read is the same empty list:
 * the note still gets the report through.
 */
export async function callReportReasons(): Promise<readonly CallReportReason[]> {
  try {
    const { items } = await api(
      { path: `/report-reasons${query({ entityType: 'call' })}` },
      z
        .object({
          items: z.array(
            z.looseObject({ key: z.string(), label: z.string(), requiresNote: z.boolean() }),
          ),
        })
        .loose(),
    );
    return items.map(({ key, label, requiresNote }) => ({ key, label, requiresNote }));
  } catch {
    return [];
  }
}
