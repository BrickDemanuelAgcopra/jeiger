/**
 * "Who pays?" after a Rock-Paper-Scissors match (TASK-211b · `RPS-5`, PRD §12
 * q1335 D1, q1338) — the four routes TASK-211 added, read off
 * `modules/costshare/rps-payment.controller.ts`.
 *
 * | call | API route | who |
 * |---|---|---|
 * | `rpsPayment` | `GET /events/:eventId/rps/payment` | either of the date's two people |
 * | `answerRpsPayment('yes' / 'no')` | `POST …/rps/confirm` | the person asked |
 * | `answerRpsPayment('split')` | `POST …/rps/split` | the loser, after a No |
 * | `answerRpsPayment('cancel')` | `POST …/rps/cancel` | the loser: Cancel the date |
 *
 * The API decides who may answer from the rows it wrote when it decided the
 * game; the phone only carries the press, the same as the web's action. Every
 * answer is parsed with the contracts view schema, never cast (P51).
 *
 * ## A 409 is not a failure
 *
 * It means nothing waits on this person any more — already answered, or the
 * other person moved first. `answerRpsPayment` answers `null` then, and the
 * screen re-reads what is true now, which is what the web's redirect does.
 */

import {
  rpsPaymentViewSchema,
  type RpsPaymentConfirmRequest,
  type RpsPaymentSplitRequest,
  type RpsPaymentView,
} from '@jeiger/contracts';

import { ApiError, api } from './client';

/** What a press sends: the web action's four answers. */
export type RpsPaymentPress =
  | { readonly answer: 'yes' }
  | { readonly answer: 'no' }
  | { readonly answer: 'split'; readonly loserPct: number }
  | { readonly answer: 'cancel' };

const paymentPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}/rps`;

/**
 * `GET /events/:eventId/rps/payment` — where this viewer stands. `null` for
 * anybody who is not one of the date's two people (403/404), the same as the
 * web's `eventRpsPayment`.
 */
export async function rpsPayment(eventId: string): Promise<RpsPaymentView | null> {
  try {
    return await api({ path: `${paymentPath(eventId)}/payment` }, rpsPaymentViewSchema);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}

/** The route and body one press goes to. */
export function rpsPaymentRequest(
  eventId: string,
  press: RpsPaymentPress,
): {
  readonly path: string;
  readonly body: RpsPaymentConfirmRequest | RpsPaymentSplitRequest | Record<string, never>;
} {
  const base = paymentPath(eventId);
  switch (press.answer) {
    case 'split':
      return { path: `${base}/split`, body: { loserPct: press.loserPct } };
    case 'cancel':
      return { path: `${base}/cancel`, body: {} };
    default:
      return { path: `${base}/confirm`, body: { pay: press.answer === 'yes' } };
  }
}

/**
 * One answer. The key belongs to the decision (`useIdempotencyKey`): a Yes is
 * what lets settlement charge a card, so a retry of the same press replays it.
 *
 * Answers the view after the answer, or `null` on a 409 (re-read the view).
 * Any other refusal throws the `ApiError`, whose sentence the sheet shows.
 */
export async function answerRpsPayment(
  eventId: string,
  press: RpsPaymentPress,
  idempotencyKey: string,
): Promise<RpsPaymentView | null> {
  const { path, body } = rpsPaymentRequest(eventId, press);
  try {
    return await api({ method: 'POST', path, body, idempotencyKey }, rpsPaymentViewSchema);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return null;
    throw error;
  }
}
