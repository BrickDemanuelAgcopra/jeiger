import 'server-only';

/**
 * The consumer plan screen's reads (TASK-094a · `PLAN-1`, `PLAN-3`; feature map
 * §29, §39).
 *
 * Three routes, each parsed with its contracts wire schema — a hand-written
 * interface is how the business app's plan list drifted (P51):
 *
 * - `GET /plans?audience=consumer` is `@Public()` and answers the plans **priced
 *   for this request** (the edge's country, the web platform, the viewer's
 *   price-test variant), so the edge headers are forwarded and the token is
 *   sent when there is one. A plan not sold here is simply absent.
 * - `GET /me/subscriptions` and `GET /me/billing/payment-methods` are the
 *   viewer's own; signed out, neither is asked.
 *
 * A failed catalogue read is `null` (the page says it could not be loaded);
 * a failed read of the viewer's own rows is an empty list only when there is
 * no session — otherwise it is `null` too, because "you have no plan" drawn
 * over a read that failed would offer somebody a second subscription.
 */

import {
  BillingSubscriptionListSchema,
  PaymentMethodSchema,
  PublicPlanListSchema,
  type BillingSubscription,
  type PaymentMethod,
  type PublicPlan,
} from '@jeiger/contracts';
import { z } from 'zod';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const PaymentMethodListSchema = z.object({ items: z.array(PaymentMethodSchema) }).strict();

async function read<T>(
  path: string,
  schema: z.ZodType<T>,
  token: string | undefined,
): Promise<T | null> {
  try {
    const parsed = schema.safeParse(
      await apiFetch<unknown>({
        path,
        ...(token === undefined ? {} : { accessToken: token }),
        forward: await forwardedFromHeaders(),
      }),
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

export interface PlanScreenData {
  /** `null` when the catalogue could not be read. */
  readonly plans: readonly PublicPlan[] | null;
  readonly signedIn: boolean;
  /** Every subscription the viewer has held; `null` when it could not be read. */
  readonly subscriptions: readonly BillingSubscription[] | null;
  /** The viewer's saved methods; `null` when they could not be read. */
  readonly paymentMethods: readonly PaymentMethod[] | null;
}

export async function planScreen(): Promise<PlanScreenData> {
  const token = await accessToken();
  const [plans, subscriptions, methods] = await Promise.all([
    read('/plans?audience=consumer', PublicPlanListSchema, token),
    token === undefined
      ? Promise.resolve({ items: [] })
      : read('/me/subscriptions', BillingSubscriptionListSchema, token),
    token === undefined
      ? Promise.resolve({ items: [] })
      : read('/me/billing/payment-methods', PaymentMethodListSchema, token),
  ]);
  return {
    plans,
    signedIn: token !== undefined,
    subscriptions: subscriptions?.items ?? null,
    paymentMethods: methods?.items ?? null,
  };
}

/**
 * TASK-094b · the viewer's subscriptions alone, for the deletion screen's
 * store notice (PRD §12 q498). `null` when there is no session or the read
 * failed — the screen then names no store rather than guessing.
 */
export async function mySubscriptions(): Promise<readonly BillingSubscription[] | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  return (await read('/me/subscriptions', BillingSubscriptionListSchema, token))?.items ?? null;
}
