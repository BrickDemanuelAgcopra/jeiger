/**
 * The plan catalogue as the phone reads it (TASK-094i · `PLAN-1`; the web's
 * `lib/server/plans.ts`).
 *
 * `GET /plans?audience=consumer` is `@Public()`: the phone sends its token
 * when it has one and nothing otherwise. The answer is parsed with the wire
 * schema (P51). What the phone takes from it is the plan's **name, description
 * and whether it is the free tier** — never its price: the API quotes the web's
 * card price, and on the phone the only price shown is the store's own
 * (`StoreCatalogSchema`'s note — App Store and Play rules require it, and a
 * JEIGER price beside it could only ever disagree).
 */

import { PublicPlanListSchema, type PublicPlan } from '@jeiger/contracts';

import { api, query } from './client';

export async function consumerPlans(): Promise<readonly PublicPlan[]> {
  return api({ path: `/plans${query({ audience: 'consumer' })}` }, PublicPlanListSchema);
}
