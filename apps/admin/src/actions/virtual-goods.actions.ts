'use server';

/**
 * The virtual-goods consoles' writes (`RPS-8`, `MON-1`; feature map §13,
 * §40; P102d · TASK-102d) — the API's verbs and no others.
 *
 * **Items** (`/admin/virtual-goods/items`, `permission.games.manage`): create
 * and edit. A SKU and a kind never change — an inventory and an equip slot
 * were sold against them — and there is no delete. **Coin packs**
 * (`/admin/coin-packs`, `permission.plan.edit`, the consumables console's
 * key): create (off sale; code and coins fixed), price (the whole regional
 * list, replaced), map store products, and put on or off sale.
 *
 * A compliance refusal is a 422 whose `details.violations` are the guard's
 * reasons; they come back as field errors under {@link COMPLIANCE_PATH},
 * worded, so the form lists every one rather than the first. Every write is
 * audited by the API in the write's own transaction. A success redirects with
 * a closed-list `?done=` — on these dynamic pages a revalidation alone leaves
 * the table stale (P85e).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AdminCreateCoinPackSchema,
  AdminSetCoinPackPricesSchema,
  AdminUpdateCoinPackSchema,
  AdminVirtualGoodCreateSchema,
  AdminVirtualGoodUpdateSchema,
  EntityIdSchema,
  IdSchema,
  VirtualGoodKindSchema,
} from '@jeiger/contracts';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { parsePriceLines } from '@/lib/consumables';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { COMPLIANCE_PATH, assetsFromForm, violationsOf } from '@/lib/virtual-goods-consoles';

const ITEMS_PATH = '/games';
const PACKS_PATH = '/monetization/virtual-goods';

type Result = ActionResult<never> | undefined;

/* --------------------------------------------------------------- items */

export async function createVirtualGoodAction(_previous: Result, form: FormData): Promise<Result> {
  const guard = await authorise(form, 'permission.games.manage');
  if (!guard.ok) return guard;

  const kind = VirtualGoodKindSchema.safeParse(form.get('kind'));
  if (!kind.success) return failure('Choose what kind of item this is.');
  const parsed = AdminVirtualGoodCreateSchema.safeParse({
    sku: text(form, 'sku') ?? '',
    kind: kind.data,
    name: text(form, 'name') ?? '',
    description: text(form, 'description') ?? '',
    rarity: form.get('rarity'),
    priceCoins: numberOrNull(form, 'priceCoins'),
    dropRate: rateOrNull(form, 'dropRate'),
    defaultOwned: form.get('defaultOwned') === 'on',
    active: form.get('active') === 'on',
    assets: assetsFromForm(kind.data, (name) => text(form, name)),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That item could not be created.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/virtual-goods/items',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That item could not be created.', 'item');
  }
  revalidatePath(ITEMS_PATH);
  redirect(`${ITEMS_PATH}?done=item_created`);
}

export async function updateVirtualGoodAction(_previous: Result, form: FormData): Promise<Result> {
  const guard = await authorise(form, 'permission.games.manage');
  if (!guard.ok) return guard;

  const id = EntityIdSchema.safeParse(form.get('id'));
  const kind = VirtualGoodKindSchema.safeParse(form.get('kind'));
  if (!id.success || !kind.success) return failure('That item could not be identified.');
  const parsed = AdminVirtualGoodUpdateSchema.safeParse({
    name: text(form, 'name') ?? '',
    description: text(form, 'description') ?? '',
    rarity: form.get('rarity'),
    priceCoins: numberOrNull(form, 'priceCoins'),
    dropRate: rateOrNull(form, 'dropRate'),
    defaultOwned: form.get('defaultOwned') === 'on',
    active: form.get('active') === 'on',
    // The kind is the stored one, sent back hidden: it chooses the boxes, and
    // the API refuses a change to it anyway.
    assets: assetsFromForm(kind.data, (name) => text(form, name)),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That item could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PATCH',
      path: `/admin/virtual-goods/items/${encodeURIComponent(id.data)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That item could not be saved.', 'item');
  }
  revalidatePath(ITEMS_PATH);
  redirect(`${ITEMS_PATH}?done=item_saved`);
}

/* ---------------------------------------------------------- coin packs */

export async function createCoinPackAction(_previous: Result, form: FormData): Promise<Result> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const parsed = AdminCreateCoinPackSchema.safeParse({
    code: text(form, 'code') ?? '',
    coins: Number(text(form, 'coins') ?? ''),
    storeProducts: storeProductsOf(form),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That pack could not be created.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/coin-packs',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That pack could not be created.', 'pack');
  }
  revalidatePath(PACKS_PATH);
  redirect(`${PACKS_PATH}?done=pack_created`);
}

export async function setCoinPackPricesAction(_previous: Result, form: FormData): Promise<Result> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('id'));
  if (!id.success) return failure('That pack could not be identified.');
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
  const parsed = AdminSetCoinPackPricesSchema.safeParse({ prices: lines.prices });
  if (!parsed.success) return fromZod(parsed.error, 'Those prices could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/coin-packs/${id.data}/prices`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'Those prices could not be saved.', 'pack');
  }
  revalidatePath(PACKS_PATH);
  redirect(`${PACKS_PATH}?done=pack_priced`);
}

export async function updateCoinPackAction(_previous: Result, form: FormData): Promise<Result> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('id'));
  if (!id.success) return failure('That pack could not be identified.');
  // One action, two forms: the on/off toggle sends `active`, the store-product
  // form sends the two products. Whatever is absent is left alone.
  const active = form.get('active');
  const parsed = AdminUpdateCoinPackSchema.safeParse({
    ...(typeof active === 'string' ? { active: active === 'true' } : {}),
    ...(form.has('apple') || form.has('google') ? { storeProducts: storeProductsOf(form) } : {}),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That pack could not be changed.');

  try {
    await apiFetch<unknown>({
      method: 'PATCH',
      path: `/admin/coin-packs/${id.data}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That pack could not be changed.', 'pack');
  }
  revalidatePath(PACKS_PATH);
  redirect(
    `${PACKS_PATH}?done=${parsed.data.storeProducts === undefined ? 'pack_switched' : 'pack_mapped'}`,
  );
}

/* ------------------------------------------------------------- helpers */

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** An empty box is `null` ("not sold"); anything else is a number the schema judges. */
function numberOrNull(form: FormData, name: string): number | null {
  const value = text(form, name);
  return value === undefined ? null : Number(value);
}

/**
 * A drop rate is typed as a percentage — 2.5 means 2.5% — and stored as a
 * probability, at the column's own precision (`numeric(7,6)`): a rate the API
 * was given to six places must survive an edit of the item's price unchanged.
 */
function rateOrNull(form: FormData, name: string): number | null {
  const value = numberOrNull(form, name);
  return value === null ? null : Math.round(value * 10_000) / 1_000_000;
}

function storeProductsOf(form: FormData): { apple?: string; google?: string } {
  const apple = text(form, 'apple');
  const google = text(form, 'google');
  return {
    ...(apple === undefined ? {} : { apple }),
    ...(google === undefined ? {} : { google }),
  };
}

function apiFailure(error: unknown, fallback: string, kind: 'item' | 'pack'): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  const violations = violationsOf(error.envelope.details, kind);
  return failure(error.envelope.message, {
    fieldErrors: [
      ...error.fieldErrors,
      ...violations.map((violation) => ({
        path: COMPLIANCE_PATH,
        code: violation.reason,
        message: `${violation.sentence} (${violation.detail})`,
      })),
    ],
    code: error.code,
  });
}
