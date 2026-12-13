import 'server-only';

/**
 * Gift reads for the consumer site (P76 · TASK-076b · `HOME-5`, `COL-2`).
 *
 * The P72 `read()` shape: every answer is **parsed with the contracts wire
 * schema**, a 404/400 is a missing section (`null`), and a 403/409/503 is a
 * `Refused` that keeps the API's `reason` — `can()`'s step for `gift.send`
 * (`flag`, `plan`…) or the gift module's own (`not_priced`,
 * `business_not_payable`…) — so the page words the refusal instead of
 * rendering an empty checkout.
 */

import {
  GiftPayableBusinessesSchema,
  GiftQuoteSchema,
  ReceivedGiftListSchema,
  ReceivedGiftSchema,
  SentGiftListSchema,
  type GiftQuote,
  type ReceivedGift,
  type SentGift,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** A read the API refused. `reason` is the pipeline step or the gift module's code. */
export interface GiftRefused {
  readonly refused: true;
  readonly status: number;
  readonly reason: string | undefined;
  readonly message: string;
}

export type GiftRead<T> = T | GiftRefused | null;

export function isGiftRefused<T>(value: GiftRead<T>): value is GiftRefused {
  return typeof value === 'object' && value !== null && 'refused' in value;
}

async function read<T>(route: string, path: string, schema: z.ZodType<T>): Promise<GiftRead<T>> {
  const token = await accessToken();
  if (token === undefined) return null;

  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      path,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || error.status === 400) return null;
    if (error.status === 403 || error.status === 409 || error.status === 503) {
      return {
        refused: true,
        status: error.status,
        reason: error.denyReason,
        message: error.envelope.message,
      };
    }
    throw error;
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

/**
 * TASK-193 (PRD §12 q1302, q1304): whether this shop can be paid for a gift.
 * `true` when it can **or when that is unknown** — signed out, the flag off
 * (`null` from the API), or any failure — because q1304's rule is that unknown
 * draws Gift this exactly as before, with the checkout's worded 409. Only a
 * known answer that leaves the shop out is `false`.
 */
export async function giftPayable(businessId: string): Promise<boolean> {
  try {
    const answer = await read(
      'GET /gifts/payable-businesses',
      `/gifts/payable-businesses?${new URLSearchParams({ businessId }).toString()}`,
      GiftPayableBusinessesSchema,
    );
    if (answer === null || isGiftRefused(answer)) return true;
    return answer.payableBusinessIds === null || answer.payableBusinessIds.includes(businessId);
  } catch {
    return true;
  }
}

/** What gifting this product costs where the viewer is. */
export async function giftQuote(
  productId: string,
  variantId?: string,
): Promise<GiftRead<GiftQuote>> {
  // TASK-294: a product sold in variants is quoted as the chosen one.
  const query = new URLSearchParams({ productId });
  if (variantId !== undefined) query.set('variantId', variantId);
  return read('GET /gifts/quote', `/gifts/quote?${query.toString()}`, GiftQuoteSchema);
}

export async function sentGifts(): Promise<readonly SentGift[]> {
  const page = await read('GET /me/gifts/sent', '/me/gifts/sent', SentGiftListSchema);
  return page === null || isGiftRefused(page) ? [] : page.items;
}

export async function receivedGifts(): Promise<readonly ReceivedGift[]> {
  const page = await read('GET /me/gifts/received', '/me/gifts/received', ReceivedGiftListSchema);
  return page === null || isGiftRefused(page) ? [] : page.items;
}

export async function receivedGift(giftId: string): Promise<ReceivedGift | null> {
  const gift = await read(
    'GET /me/gifts/received/:giftId',
    `/me/gifts/received/${encodeURIComponent(giftId)}`,
    ReceivedGiftSchema,
  );
  return gift === null || isGiftRefused(gift) ? null : gift;
}
