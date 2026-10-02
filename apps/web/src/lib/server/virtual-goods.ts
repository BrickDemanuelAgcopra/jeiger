import 'server-only';

/**
 * The RPS economy's reads (P102c · TASK-102c · `RPS-8`; feature map §13
 * "Buy/earn/equip").
 *
 * - `GET /me/virtual-goods` — the catalogue, the balance, what is owned and
 *   equipped, and whether the age gate lets this person take part. Every
 *   route is `@Requires('rps.cosmetics')`, so a deployment with the
 *   `virtual_goods` flag off answers 403 with `can()`'s step: that is a
 *   `Refused` (P72's shape), never an empty shop.
 * - `GET /me/coins/ledger` — the coin history, newest first, paged by `before`.
 * - `GET /me/coins/packs` — coin packs priced **for this request** (the
 *   edge's country), so the edge headers are forwarded.
 * - `GET /me/billing/payment-methods` — a saved card to offer (P94b's read).
 *
 * Everything is parsed with the contracts schema, never cast (P51). A failed
 * pack read is `null`: "nothing on sale here" over a read that failed would
 * be a claim nobody made.
 */

import {
  CoinLedgerPageSchema,
  MeVirtualGoodsSchema,
  PaymentMethodSchema,
  PricedCoinPackListSchema,
  type CoinLedgerPage,
  type MeVirtualGoods,
  type PaymentMethod,
  type PricedCoinPack,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import type { Read } from '@/lib/server/dating';
import { accessToken } from '@/lib/server/session';

const PaymentMethodListSchema = z.object({ items: z.array(PaymentMethodSchema) }).strict();

/** A gated read: `T`, `null` (404/400, or signed out), or a `Refused` keeping `can()`'s step. */
async function gated<T>(path: string, schema: z.ZodType<T>): Promise<Read<T>> {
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
    throw new Error(`The API answered GET ${path} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

/** A read whose failure is "could not be read" — `null` — rather than an error page. */
async function lenient<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const parsed = schema.safeParse(
      await apiFetch<unknown>({ path, accessToken: token, forward: await forwardedFromHeaders() }),
    );
    if (!parsed.success) {
      console.warn(`The API answered GET ${path} with a shape this app does not recognise.`);
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

/** `GET /me/virtual-goods`. */
export function myVirtualGoods(): Promise<Read<MeVirtualGoods>> {
  return gated('/me/virtual-goods', MeVirtualGoodsSchema);
}

/**
 * The catalogue for the arena, which must draw whatever happens: any failure
 * is `null` and the arena draws the seeded defaults (`cosmeticsLookup`).
 */
export async function arenaCatalogue(): Promise<MeVirtualGoods | null> {
  try {
    const view = await myVirtualGoods();
    return view === null || 'refused' in view ? null : view;
  } catch {
    return null;
  }
}

/** `GET /me/coins/ledger` — one page, older than `before` when given. */
export function coinLedger(before?: string): Promise<Read<CoinLedgerPage>> {
  const params = new URLSearchParams({ limit: '25' });
  if (before !== undefined) params.set('before', before);
  return gated(`/me/coins/ledger?${params.toString()}`, CoinLedgerPageSchema);
}

export interface CoinPurchaseOptions {
  /** `null` when the packs could not be read. */
  readonly packs: readonly PricedCoinPack[] | null;
  /** `null` when the saved methods could not be read. */
  readonly paymentMethods: readonly PaymentMethod[] | null;
}

/** The packs on sale here and the saved cards to buy them with. */
export async function coinPurchaseOptions(): Promise<CoinPurchaseOptions> {
  const [packs, methods] = await Promise.all([
    lenient('/me/coins/packs', PricedCoinPackListSchema),
    lenient('/me/billing/payment-methods', PaymentMethodListSchema),
  ]);
  return { packs: packs?.items ?? null, paymentMethods: methods?.items ?? null };
}
