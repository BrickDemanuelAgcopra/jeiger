import 'server-only';

/**
 * The wallet screen's reads (TASK-094b · `PAY-2`; feature map §28).
 *
 * - `GET /me/wallet` is `lib/server/dating.ts`'s `wallet()` — the dating
 *   screens already draw its credits, and a second reader could parse it two
 *   ways. A refusal keeps `can()`'s step.
 * - `GET /me/wallet/skus` is priced **for this request** (the edge's country),
 *   so the edge headers are forwarded.
 * - `GET /me/billing/payment-methods` offers a saved card; `null` when it
 *   could not be read, and the screen then offers only a new card.
 *
 * A failed catalogue read is `null`: "nothing on sale here" drawn over a read
 * that failed would be a claim nobody made.
 */

import {
  PaymentMethodSchema,
  PricedConsumableSkuListSchema,
  type PaymentMethod,
  type PricedConsumableSku,
  type WalletView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { wallet, type Read } from '@/lib/server/dating';
import { accessToken } from '@/lib/server/session';

const PaymentMethodListSchema = z.object({ items: z.array(PaymentMethodSchema) }).strict();

async function read<T>(path: string, schema: z.ZodType<T>, token: string): Promise<T | null> {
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

export interface WalletScreenData {
  readonly wallet: Read<WalletView>;
  /** `null` when the packs could not be read. */
  readonly skus: readonly PricedConsumableSku[] | null;
  /** `null` when the saved methods could not be read. */
  readonly paymentMethods: readonly PaymentMethod[] | null;
}

/** `undefined` when there is no session. */
export async function walletScreen(): Promise<WalletScreenData | undefined> {
  const token = await accessToken();
  if (token === undefined) return undefined;
  const [view, skus, methods] = await Promise.all([
    wallet(),
    read('/me/wallet/skus', PricedConsumableSkuListSchema, token),
    read('/me/billing/payment-methods', PaymentMethodListSchema, token),
  ]);
  return { wallet: view, skus: skus?.items ?? null, paymentMethods: methods?.items ?? null };
}
