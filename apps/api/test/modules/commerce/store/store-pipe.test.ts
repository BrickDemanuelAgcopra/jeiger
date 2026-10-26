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

import { BadRequestException, type ArgumentMetadata } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { ValidationFailedException } from '../../../../src/common/exceptions/validation-failed.exception.js';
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

  // Which layer refuses matters: a body the pipe refuses never reaches the
  // controller, so it proves nothing about `.strict()`. The class-validator
  // rules only demand the sent store's fields (`@ValidateIf` skips the other
  // store's), so a body with the other store's field added passes the pipe and
  // only the controller's strict branch can refuse it.
  it.each([
    [
      'purchase',
      StorePurchaseDto,
      { store: 'apple', signedTransaction: SIGNED, purchaseToken: 'opaque-token' },
      'That is not a purchase from this store.',
    ],
    [
      'restore',
      StoreRestoreDto,
      {
        store: 'apple',
        signedTransactions: [SIGNED],
        purchases: [{ productId: 'plus.monthly', purchaseToken: 'opaque-token' }],
      },
      'That is not a restore for this store.',
    ],
  ])(
    'still refuses the other store’s field on a %s, at the controller (the branches stay .strict())',
    async (route, metatype, json, message) => {
      await expect(piped(metatype, json)).resolves.toBeInstanceOf(metatype);
      const { controller, seen } = meStore();
      await expect(
        (async () => {
          const dto = await piped(metatype, json);
          return route === 'purchase'
            ? controller.purchase(principal, {} as never, dto)
            : controller.restore(principal, {} as never, dto);
        })(),
      ).rejects.toThrow(new BadRequestException(message));
      expect(seen).toEqual([]);
    },
  );

  it('refuses a body missing the sent store’s own field, at the pipe', async () => {
    await expect(
      piped(StoreRestoreDto, { store: 'google', signedTransactions: [SIGNED] }),
    ).rejects.toBeInstanceOf(ValidationFailedException);
  });

  it('refuses a key no DTO declares, at the pipe', async () => {
    await expect(
      piped(StorePurchaseDto, { store: 'apple', signedTransaction: SIGNED, receipt: 'x' }),
    ).rejects.toBeInstanceOf(ValidationFailedException);
  });
});
