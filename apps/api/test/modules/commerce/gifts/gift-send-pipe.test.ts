/**
 * `POST /gifts` from the object the controller is actually handed (`HOME-5`,
 * `COL-2`; TASK-196).
 *
 * Every send on prod answered 400 "The recipient does not match its kind"
 * (2026-10-26, TASK-191's live test): the global ValidationPipe hands the
 * controller a `GiftCreateDto` whose `GiftRecipientDto` carries all five
 * optional fields as own `undefined` keys, and every recipient branch of
 * `GiftCreateRequestSchema` is `.strict()`. The route tests passed because
 * they called `send` with a plain object no pipe had touched.
 *
 * So the body here goes through `createValidationPipe()` — the factory
 * `bootstrap.ts` installs, not a copy of its options — and only then to the
 * controller. The first case pins the mechanism, as `as-submitted.test.ts`
 * does for invitations: if the pipe ever stops manufacturing the keys, the
 * fix is unnecessary and somebody should know.
 */

import type { ArgumentMetadata } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { createValidationPipe } from '../../../../src/common/pipes/validation.pipe.js';
import { GiftCreateDto } from '../../../../src/modules/commerce/gifts/gift.dto.js';
import { GiftsController } from '../../../../src/modules/commerce/gifts/gifts.controller.js';
import { FRIEND, GIFT, PRODUCT, SENDER } from './gift-fakes.js';

const COLLECTION = '76767676-bbbb-4bbb-8bbb-76767676bb08';
const ITEM = '76767676-bbbb-4bbb-8bbb-76767676bb09';

const BODY: ArgumentMetadata = { type: 'body', metatype: GiftCreateDto, data: '' };
const principal = { id: SENDER } as never;
const request = { geo: { country: 'GB' }, headers: { 'idempotency-key': 'k1' } } as never;

/** What the real pipe makes of the JSON a client sent. */
async function piped(json: unknown): Promise<GiftCreateDto> {
  return (await createValidationPipe().transform(json, BODY)) as GiftCreateDto;
}

function controller(purchased: unknown[]): GiftsController {
  return new GiftsController(
    {
      purchase: async (args: { request: unknown }) => {
        purchased.push(args.request);
        return { giftId: GIFT };
      },
    } as never,
    {} as never,
    {} as never,
  );
}

async function send(json: unknown): Promise<unknown[]> {
  const purchased: unknown[] = [];
  await controller(purchased).send(principal, request, await piped(json));
  return purchased;
}

describe('POST /gifts through the real ValidationPipe', () => {
  it('is handed a recipient carrying every declared field, which is why it needs asSubmitted', async () => {
    const dto = await piped({
      productId: PRODUCT,
      recipient: { kind: 'email', email: 'friend@example.com' },
    });

    expect(Object.keys(dto.recipient).toSorted()).toEqual(
      ['collectionId', 'email', 'itemId', 'kind', 'phone', 'userId'].toSorted(),
    );
  });

  it.each([
    ['user', { kind: 'user', userId: FRIEND }],
    ['email', { kind: 'email', email: 'friend@example.com' }],
    ['phone', { kind: 'phone', phone: '+447700900123' }],
    ['wishlist', { kind: 'wishlist', collectionId: COLLECTION, itemId: ITEM }],
  ])('sends to a %s recipient, with exactly the keys the client sent', async (_kind, recipient) => {
    expect(await send({ productId: PRODUCT, recipient })).toEqual([
      { productId: PRODUCT, recipient },
    ]);
  });

  it('keeps a paymentMethodId the client did send', async () => {
    const recipient = { kind: 'user', userId: FRIEND };
    expect(await send({ productId: PRODUCT, recipient, paymentMethodId: GIFT })).toEqual([
      { productId: PRODUCT, recipient, paymentMethodId: GIFT },
    ]);
  });

  it('refuses a key no DTO declares, at the pipe (forbidNonWhitelisted)', async () => {
    await expect(
      piped({
        productId: PRODUCT,
        recipient: { kind: 'email', email: 'friend@example.com', nickname: 'x' },
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('still refuses a declared field that does not belong to the kind (the branch stays .strict())', async () => {
    await expect(
      send({
        productId: PRODUCT,
        recipient: { kind: 'email', email: 'friend@example.com', userId: FRIEND },
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('refuses a kind whose own field is missing', async () => {
    await expect(
      send({ productId: PRODUCT, recipient: { kind: 'user', email: 'friend@example.com' } }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
