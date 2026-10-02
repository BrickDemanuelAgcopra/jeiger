'use server';

/**
 * The RPS economy's writes (P102c · TASK-102c · `RPS-8`; feature map §13
 * "Buy/earn/equip"), over P102a's `/me/virtual-goods/*` and P102b's
 * `POST /me/coins/purchases`.
 *
 * P28's four steps on every one: same-origin + CSRF, the contracts schema,
 * the session, then the API. The idempotency key belongs to the decision
 * (P56): the form mints it when the person presses Buy or Send and reuses it
 * on a retry, so a double press is one spend. There is no route that names a
 * coin recipient and none is built here: the one thing that reaches another
 * person is a cosmetic the sender's coins buy them (PDD §9.4).
 *
 * A refusal keeps the API's reason as `code` (`insufficient_coins`, `age`,
 * `recipient_ineligible`…) and is worded from `virtualGoods.refusal.*`; a
 * reason this app does not word shows the API's own sentence. A write that
 * landed `redirect()`s with a closed-list outcome (P85e): the balance and the
 * inventory it changed are on the page it lands on.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { z } from 'zod';
import {
  CoinPurchaseRequestSchema,
  CoinPurchaseResultSchema,
  EquipSlotSchema,
  VirtualGoodAcquisitionSchema,
  VirtualGoodGiftRequestSchema,
  VirtualGoodPurchaseRequestSchema,
  EntityIdSchema,
  MeVirtualGoodsSchema,
  type CoinPurchaseResult,
} from '@jeiger/contracts';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import {
  COINS_PATH,
  economyRefusalOf,
  INVENTORY_PATH,
  SHOP_PATH,
  withOutcome,
} from '@/lib/virtual-goods-view';
import { purchaseNextOf } from '@/lib/wallet-view';

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

/** P28's first and third steps; the token, or the failure to return. */
async function guard(form: FormData): Promise<string | ActionFailure> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  }
  return token;
}

/**
 * The API's refusal in this app's words. A 5xx carries no message and no
 * reason (q680), so it is worded by its status: nothing was spent.
 */
async function fromApi(error: unknown, fallbackKey: 'buy' | 'gift' | 'equip' | 'coins') {
  const t = await getTranslations('virtualGoods');
  const fallback = t(`failed.${fallbackKey}`);
  if (!(error instanceof ApiError)) return failure(fallback);
  if (error.status >= 500) {
    return failure(t('failed.unavailable'), { code: 'service_unavailable' });
  }
  const code = error.denyReason ?? error.code;
  const known = economyRefusalOf(code);
  if (known !== undefined) return failure(t(`refusal.${known}`), { code });
  if (code === 'flag') return failure(t('refusal.flag'), { code });
  return failure(error.envelope.message || fallback, { fieldErrors: error.fieldErrors, code });
}

/** `POST /me/virtual-goods/purchases` — an item for oneself, with coins. */
export async function buyItem(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const token = await guard(form);
  if (typeof token !== 'string') return token;
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.');
  const parsed = VirtualGoodPurchaseRequestSchema.safeParse({ itemId: field(form, 'itemId') });
  if (!parsed.success) return fromZod(parsed.error, 'Choose an item first.');

  try {
    VirtualGoodAcquisitionSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/virtual-goods/purchases',
        body: parsed.data,
        accessToken: token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
  } catch (error) {
    return fromApi(error, 'buy');
  }
  revalidatePath(SHOP_PATH);
  revalidatePath(INVENTORY_PATH);
  redirect(withOutcome(SHOP_PATH, 'bought'));
}

/** `POST /me/virtual-goods/gifts` — the sender's coins buy the recipient an item. */
export async function giftItem(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const token = await guard(form);
  if (typeof token !== 'string') return token;
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.');
  const parsed = VirtualGoodGiftRequestSchema.safeParse({
    itemId: field(form, 'itemId'),
    recipientUserId: field(form, 'recipientUserId'),
  });
  if (!parsed.success) {
    const t = await getTranslations('virtualGoods');
    return fromZod(parsed.error, t('gift.chooseRecipient'));
  }

  try {
    VirtualGoodAcquisitionSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/virtual-goods/gifts',
        body: parsed.data,
        accessToken: token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
  } catch (error) {
    return fromApi(error, 'gift');
  }
  revalidatePath(SHOP_PATH);
  redirect(withOutcome(SHOP_PATH, 'gifted'));
}

/**
 * `PUT /me/virtual-goods/equipped` — one slot. An empty `itemId` unequips;
 * the room reads the change at the next join (PRD §12 q1016).
 */
export async function equipItem(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const token = await guard(form);
  if (typeof token !== 'string') return token;
  const slot = EquipSlotSchema.safeParse(field(form, 'slot'));
  const raw = field(form, 'itemId');
  const itemId = raw === undefined ? null : EntityIdSchema.safeParse(raw);
  if (!slot.success || (itemId !== null && !itemId.success)) {
    return failure('Reload the page and try again.', { code: 'validation_failed' });
  }

  try {
    MeVirtualGoodsSchema.parse(
      await apiFetch<unknown>({
        method: 'PUT',
        path: '/me/virtual-goods/equipped',
        body: { [slot.data]: itemId === null ? null : itemId.data },
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return fromApi(error, 'equip');
  }
  revalidatePath(INVENTORY_PATH);
  revalidatePath(SHOP_PATH);
  redirect(withOutcome(INVENTORY_PATH, 'equipped'));
}

/**
 * `POST /me/coins/purchases` — a coin pack, with money (P102b). With a saved
 * card the API charges it at once; otherwise it answers a PaymentIntent's
 * client secret and Stripe Elements takes the card in Stripe's own iframe
 * (P94b's `buyPack` arrangement). No card data touches JEIGER.
 */
export async function buyCoinPack(
  _previous: ActionResult<CoinPurchaseResult> | undefined,
  form: FormData,
): Promise<ActionResult<CoinPurchaseResult>> {
  const token = await guard(form);
  if (typeof token !== 'string') return token;
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.');
  const method = field(form, 'paymentMethodId');
  const parsed = CoinPurchaseRequestSchema.safeParse({
    pack: field(form, 'pack'),
    ...(method === undefined || method === 'new' ? {} : { paymentMethodId: method }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Choose a pack first.');

  let result: CoinPurchaseResult;
  try {
    result = CoinPurchaseResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/coins/purchases',
        body: parsed.data,
        accessToken: token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
  } catch (error) {
    return fromApi(error, 'coins');
  }

  const next = purchaseNextOf(result);
  if (next.next === 'refused') {
    const t = await getTranslations('virtualGoods');
    return failure(t('coins.declined'), { code: 'payment_failed' });
  }
  if (next.next === 'confirm') return success(result);
  revalidatePath(COINS_PATH);
  redirect(withOutcome(COINS_PATH, next.outcome));
}
