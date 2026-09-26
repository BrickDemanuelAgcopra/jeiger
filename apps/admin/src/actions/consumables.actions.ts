'use server';

/**
 * The Consumables console's writes (`PAY-2`; feature map §28 "Consumables
 * catalog, package manager, pricing, expiration"; P68 · TASK-068).
 *
 * Three verbs, and they are the API's: **create** a pack (off sale — kind and
 * quantity are fixed for good), **price** it (the whole regional list,
 * replaced), and put it **on or off sale**. There is no delete and no edit of
 * what a pack holds: somebody may have bought it, and a different pack is a
 * new code. Every write is `permission.plan.edit` — the plan builder's key —
 * and the API writes the `admin_audit` row in the same transaction.
 */

import { revalidatePath } from 'next/cache';
import {
  AdminCreateConsumableSkuSchema,
  AdminSetConsumablePricesSchema,
  type ConsumableSku,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { parsePriceLines } from '@/lib/consumables';
import { readBoostTerms } from '@/lib/value-driver-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const CONSUMABLES_PATH = '/subscriptions/consumables';

export interface SkuWriteResult {
  readonly id: string;
  readonly code: string;
}

export async function createSkuAction(
  _previous: ActionResult<SkuWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<SkuWriteResult>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const expiry = text(form, 'expiryDays');
  // TASK-092i · a Spotlight pack's own boost terms (TASK-092g). Set here or
  // never: the database freezes them with the pack, like kind and quantity.
  const boost = readBoostTerms(text(form, 'boostMinutes'), text(form, 'boostMultiplier'));
  if (!boost.ok) {
    return failure('That pack could not be created.', {
      fieldErrors: [{ path: boost.field, code: 'incomplete', message: boost.message }],
      code: 'validation_failed',
    });
  }
  const parsed = AdminCreateConsumableSkuSchema.safeParse({
    code: text(form, 'code') ?? '',
    kind: form.get('kind'),
    quantity: Number(text(form, 'quantity') ?? ''),
    expiryDays: expiry === undefined ? null : Number(expiry),
    storeProducts: {
      ...(text(form, 'apple') === undefined ? {} : { apple: text(form, 'apple') }),
      ...(text(form, 'google') === undefined ? {} : { google: text(form, 'google') }),
    },
    boost: boost.boost,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That pack could not be created.');

  try {
    const created = await apiFetch<ConsumableSku>({
      method: 'POST',
      path: '/admin/consumables/skus',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(CONSUMABLES_PATH);
    return success({ id: created.id, code: created.code });
  } catch (error) {
    return apiFailure(error, 'That pack could not be created.');
  }
}

export async function setSkuPricesAction(
  _previous: ActionResult<SkuWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<SkuWriteResult>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That pack could not be identified.');

  const lines = parsePriceLines(String(form.get('prices') ?? ''));
  if (!lines.ok) {
    return failure('Those prices could not be read.', {
      fieldErrors: lines.errors.map((error) => ({
        path: 'prices',
        code: 'invalid_line',
        message: error.message,
      })),
      code: 'validation_failed',
    });
  }
  const parsed = AdminSetConsumablePricesSchema.safeParse({ prices: lines.prices });
  if (!parsed.success) return fromZod(parsed.error, 'Those prices could not be saved.');

  try {
    const saved = await apiFetch<ConsumableSku>({
      method: 'PUT',
      path: `/admin/consumables/skus/${encodeURIComponent(id)}/prices`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(CONSUMABLES_PATH);
    return success({ id: saved.id, code: saved.code });
  } catch (error) {
    return apiFailure(error, 'Those prices could not be saved.');
  }
}

export async function setSkuActiveAction(
  _previous: ActionResult<SkuWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<SkuWriteResult>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That pack could not be identified.');
  const active = String(form.get('active') ?? '') === 'true';

  try {
    const saved = await apiFetch<ConsumableSku>({
      method: 'PATCH',
      path: `/admin/consumables/skus/${encodeURIComponent(id)}`,
      body: { active },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(CONSUMABLES_PATH);
    return success({ id: saved.id, code: saved.code });
  } catch (error) {
    return apiFailure(error, 'That pack could not be changed.');
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
