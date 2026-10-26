/**
 * `POST /me/store/purchases` and `/me/store/restore` from the object the
 * controller is actually handed (`PAY-1` mobile; TASK-196).
 *
 * `StorePurchaseDto` and `StoreRestoreDto` declare both stores' fields, so the
 * global ValidationPipe hands the controller an instance that carries the
 * other store's fields as own `undefined` keys, and each branch of the two
 * unions is `.strict()`. Every purchase and every restore, on either store,
 * answered 400 until the controller parsed `asSubmitted(body)`. The route tests
 * in `store-controllers.test.ts` call the controller with plain objects no
 * pipe had touched, which is why they passed.
 *
 * The bodies here go through `createValidationPipe()`, the factory
 * `bootstrap.ts` installs.
 */

import type { ArgumentMetadata } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { createValidationPipe } from '../../../../src/common/pipes/validation.pipe.js';
import { MeStoreController } from '../../../../src/modules/commerce/store/me-store.controller.js';
import {
  StorePurchaseDto,
  StoreRestoreDto,
} from '../../../../src/modules/commerce/store/store.dto.js';

const ALICE = '41000000-0000-4000-8000-000000000001';
const principal = { id: ALICE } as never;
/** Shaped like a compact JWS (three dot-separated parts); not a real one. */
const SIGNED = 'header.payload.signature';

async function piped(metatype: ArgumentMetadata['metatype'], json: unknown): Promise<never> {
  return (await createValidationPipe().transform(json, {
    type: 'body',
    metatype,
    data: '',
  })) as never;
}

function meStore(): { controller: MeStoreController; seen: unknown[] } {
  const seen: unknown[] = [];
  const controller = new MeStoreController({
    purchase: async (_userId: string, input: unknown) => {
      seen.push(input);
      return {};
    },
    restore: async (_userId: string, input: unknown) => {
      seen.push(input);
      return {};
    },
  } as never);
  return { controller, seen };
}

describe('/me/store through the real ValidationPipe', () => {
  it('is handed the other store’s fields as undefined keys, which is why it needs asSubmitted', async () => {
    const dto = (await piped(StorePurchaseDto, {
      store: 'apple',
      signedTransaction: SIGNED,
    })) as object;
    expect(Object.keys(dto).toSorted()).toEqual(
      ['productId', 'purchaseToken', 'signedTransaction', 'store'].toSorted(),
    );
  });

  it.each([
    ['apple', { store: 'apple', signedTransaction: SIGNED }],
    ['google', { store: 'google', productId: 'plus.monthly', purchaseToken: 'opaque-token' }],
  ])('records a %s purchase with exactly the keys sent', async (_store, json) => {
    const { controller, seen } = meStore();
    await controller.purchase(principal, {} as never, await piped(StorePurchaseDto, json));
    expect(seen).toEqual([json]);
  });

  it.each([
    ['apple', { store: 'apple', signedTransactions: [SIGNED] }],
    [
      'google',
      {
        store: 'google',
        purchases: [{ productId: 'plus.monthly', purchaseToken: 'opaque-token' }],
      },
    ],
  ])('restores %s purchases with exactly the keys sent', async (_store, json) => {
    const { controller, seen } = meStore();
    await controller.restore(principal, {} as never, await piped(StoreRestoreDto, json));
    expect(seen).toEqual([json]);
  });

  it('still refuses the other store’s field on a request (the branches stay .strict())', async () => {
    const { controller } = meStore();
    await expect(
      controller.purchase(
        principal,
        {} as never,
        await piped(StorePurchaseDto, {
          store: 'apple',
          signedTransaction: SIGNED,
          purchaseToken: 'opaque-token',
        }),
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      controller.restore(
        principal,
        {} as never,
        await piped(StoreRestoreDto, { store: 'google', signedTransactions: [SIGNED] }),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('refuses a key no DTO declares, at the pipe', async () => {
    await expect(
      piped(StorePurchaseDto, { store: 'apple', signedTransaction: SIGNED, receipt: 'x' }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
