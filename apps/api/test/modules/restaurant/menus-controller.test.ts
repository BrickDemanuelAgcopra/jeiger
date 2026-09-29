/**
 * P98a's routers (`RST-3`; ADR-132), route by route — the `@Requires` sweep
 * knows only that *some* gate is present:
 *
 * - every dashboard route asks `permission.menu.manage` at the business;
 * - exactly one route carries a feature key (`menu_vision`, reading a
 *   photograph), because §29 sells Menu Vision and nothing else here (q886);
 * - the guest's reads and the Order tap are `@Public()`, and the provider
 *   callback verifies before it records.
 */

import { ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { IS_PUBLIC_KEY } from '../../../src/common/decorators/public.decorator.js';
import {
  PERMISSIONS_KEY,
  PERMISSION_SCOPE_KEY,
} from '../../../src/modules/config/rbac/roles.guard.js';
import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { MenusController } from '../../../src/modules/restaurant/menus/menus.controller.js';
import {
  OrderingLinksController,
  OrderingWebhookController,
  RestaurantMenusController,
} from '../../../src/modules/restaurant/ordering/ordering.controller.js';
import { RestaurantRejectedError } from '../../../src/modules/restaurant/restaurant.errors.js';

const BUSINESS = '98989898-2222-4000-8000-000000000001';
const USER = '98989898-2222-4000-8000-000000000002';
const ID = '98989898-2222-4000-8000-000000000003';

type Proto = Record<string, unknown>;

function handlersOf(controller: { prototype: object }): string[] {
  return Object.getOwnPropertyNames(controller.prototype).filter((name) => name !== 'constructor');
}

function meta(key: string, controller: { prototype: object }, handler: string): unknown {
  return Reflect.getMetadata(key, (controller.prototype as Proto)[handler] as object);
}

describe('the menu manager’s router', () => {
  it('asks permission.menu.manage at the business on every route', () => {
    for (const controller of [MenusController, OrderingLinksController]) {
      for (const handler of handlersOf(controller)) {
        expect(meta(PERMISSIONS_KEY, controller, handler), handler).toEqual([
          'permission.menu.manage',
        ]);
        expect(meta(PERMISSION_SCOPE_KEY, controller, handler), handler).toBe('businessId');
      }
    }
  });

  it('asks for Menu Vision on reading a photograph and on nothing else', () => {
    const gated = handlersOf(MenusController).filter(
      (handler) => meta(REQUIRES_KEY, MenusController, handler) !== undefined,
    );
    expect(gated).toEqual(['importMenu']);
    expect(meta(REQUIRES_KEY, MenusController, 'importMenu')).toBe('menu_vision');
    for (const handler of handlersOf(OrderingLinksController)) {
      expect(meta(REQUIRES_KEY, OrderingLinksController, handler), handler).toBeUndefined();
    }
  });

  it('hands the services the sent fields only, and who is acting', async () => {
    const menus = { createItem: vi.fn(async () => ({})) };
    const vision = { apply: vi.fn(async () => ({})) };
    const controller = new MenusController(menus as never, vision as never);
    const request = { user: { id: USER }, geo: { country: 'US' } };

    // What class-transformer hands a handler: an own `undefined` per optional field.
    await controller.createItem(
      BUSINESS,
      ID,
      { id: USER } as never,
      request as never,
      {
        name: 'Soup',
        description: undefined,
        priceMinor: 700,
        dietary: undefined,
      } as never,
    );
    expect(menus.createItem).toHaveBeenCalledWith(
      { userId: USER, flags: expect.objectContaining({ country: 'US' }) },
      BUSINESS,
      ID,
      { name: 'Soup', priceMinor: 700 },
    );

    await controller.applyImport(
      BUSINESS,
      ID,
      { id: USER } as never,
      request as never,
      {
        name: 'Dinner',
        description: undefined,
        sections: [
          { name: 'Mains', description: undefined, items: [{ name: 'Pie', dietary: undefined }] },
        ],
      } as never,
    );
    expect(vision.apply).toHaveBeenCalledWith(expect.anything(), BUSINESS, ID, {
      name: 'Dinner',
      sections: [{ name: 'Mains', items: [{ name: 'Pie' }] }],
    });
  });

  it('maps a refusal onto its status', async () => {
    const vision = {
      import: vi.fn(async () => {
        throw new RestaurantRejectedError('vision_unavailable', 'no', { cause: 'timeout' });
      }),
    };
    const controller = new MenusController({} as never, vision as never);

    await expect(
      controller.importMenu(
        BUSINESS,
        { id: USER } as never,
        {} as never,
        {
          mediaId: ID,
          currency: 'USD',
        } as never,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('the guest’s doors', () => {
  it('reads menus and Order options, and takes a tap, signed in or not', () => {
    for (const handler of handlersOf(RestaurantMenusController)) {
      expect(meta(IS_PUBLIC_KEY, RestaurantMenusController, handler), handler).toBe(true);
      expect(meta(REQUIRES_KEY, RestaurantMenusController, handler), handler).toBeUndefined();
    }
    expect(handlersOf(RestaurantMenusController).toSorted()).toEqual([
      'menusOf',
      'orderingOptions',
      'refer',
    ]);
  });
});

describe('the provider callback', () => {
  it('verifies before it records, and tells a prober nothing about why', async () => {
    const ordering = {
      callback: vi.fn(async (provider: string) => {
        if (provider === 'direct') throw new RestaurantRejectedError('not_found', 'Not found.');
        throw new RestaurantRejectedError('callback_refused', 'Signature verification failed.', {
          detail: 'secret',
        });
      }),
    };
    const controller = new OrderingWebhookController(ordering as never);
    const request = { rawBody: Buffer.from('[]'), headers: {} };

    await expect(controller.callback('test_delivery', request)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    const refused = await controller
      .callback('test_delivery', request)
      .catch((error: unknown) => error);
    expect((refused as ForbiddenException).getResponse()).toEqual({
      message: 'Signature verification failed.',
      reason: 'callback_refused',
    });
    await expect(controller.callback('direct', request)).rejects.toBeInstanceOf(NotFoundException);
    expect(meta(IS_PUBLIC_KEY, OrderingWebhookController, 'callback')).toBe(true);
  });

  it('refuses to verify anything without the raw body', async () => {
    const ordering = { callback: vi.fn() };
    const controller = new OrderingWebhookController(ordering as never);

    await expect(controller.callback('test_delivery', { headers: {} })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(ordering.callback).not.toHaveBeenCalled();
  });

  it('answers 200 with nothing about the outcome', async () => {
    const ordering = { callback: vi.fn(async () => ['recorded']) };
    const controller = new OrderingWebhookController(ordering as never);

    expect(
      await controller.callback('test_delivery', { rawBody: Buffer.from('[]'), headers: {} }),
    ).toEqual({
      received: true,
    });
  });
});
