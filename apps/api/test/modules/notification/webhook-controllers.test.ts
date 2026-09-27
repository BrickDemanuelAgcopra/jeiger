/**
 * The two webhook consoles called directly (P91c · `INT-1`): whose endpoints
 * each asks about, that only the platform console acts as an administrator,
 * and how each refusal becomes an HTTP status.
 */

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { WEBHOOK_TOPICS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { AdminWebhooksController } from '../../../src/modules/notification/webhooks/admin-webhooks.controller.js';
import {
  BusinessWebhooksController,
  updateOf,
} from '../../../src/modules/notification/webhooks/business-webhooks.controller.js';
import type { WebhookEndpointService } from '../../../src/modules/notification/webhooks/webhook-endpoint.service.js';
import {
  WebhookRejectedError,
  invalidWebhook,
  translateWebhookError,
} from '../../../src/modules/notification/webhooks/webhook-errors.js';

const BUSINESS = '0b0b0b0b-0000-4000-8000-000000000001';
const PRINCIPAL = { id: 'u-1' } as never;
const ENDPOINT = 'ep-1';
const DELIVERY = 'd-1';

/** A service that records each call's name and arguments. */
function recordingService() {
  const calls: unknown[][] = [];
  const service = new Proxy(
    {},
    {
      get:
        (_target, name: string) =>
        async (...args: unknown[]) => {
          calls.push([name, ...args]);
          return { called: name };
        },
    },
  ) as WebhookEndpointService;
  return { service, calls };
}

describe('BusinessWebhooksController', () => {
  const owner = { type: 'business', businessId: BUSINESS };
  const person = { userId: 'u-1', admin: false };

  it('lists the topic catalogue', () => {
    const { service } = recordingService();
    const topics = new BusinessWebhooksController(service).topics();
    expect(topics.map((view) => view.topic)).toEqual([...WEBHOOK_TOPICS]);
  });

  it('acts for the business named in the path, never as an administrator', async () => {
    const { service, calls } = recordingService();
    const controller = new BusinessWebhooksController(service);
    const params = { businessId: BUSINESS, endpointId: ENDPOINT, deliveryId: DELIVERY };
    await controller.list(BUSINESS);
    await controller.create(PRINCIPAL, BUSINESS, {
      url: 'https://h.example/',
      topics: ['gift.redeemed'],
    } as never);
    await controller.create(PRINCIPAL, BUSINESS, {
      url: 'https://h.example/',
      topics: ['gift.redeemed'],
      description: 'Feed',
    } as never);
    await controller.update(PRINCIPAL, params as never, { status: 'disabled' } as never);
    await controller.rotate(PRINCIPAL, params as never);
    await controller.remove(PRINCIPAL, params as never);
    await controller.deliveries(params as never, { limit: 5 } as never);
    await controller.delivery(params as never);
    await controller.redeliver(PRINCIPAL, params as never);
    expect(calls).toEqual([
      ['list', owner],
      [
        'create',
        owner,
        { url: 'https://h.example/', description: null, topics: ['gift.redeemed'] },
        person,
      ],
      [
        'create',
        owner,
        { url: 'https://h.example/', description: 'Feed', topics: ['gift.redeemed'] },
        person,
      ],
      ['update', owner, ENDPOINT, { status: 'disabled' }, person],
      ['rotate', owner, ENDPOINT, person],
      ['remove', owner, ENDPOINT, person],
      ['deliveries', owner, ENDPOINT, { limit: 5 }],
      ['delivery', owner, ENDPOINT, DELIVERY],
      ['redeliver', owner, ENDPOINT, DELIVERY, person],
    ]);
  });
});

describe('AdminWebhooksController', () => {
  const any = { type: 'any' };
  const admin = { userId: 'u-1', admin: true };

  it('acts on any endpoint, audited as an administrator, and creates for the platform', async () => {
    const { service, calls } = recordingService();
    const controller = new AdminWebhooksController(service);
    const params = { endpointId: ENDPOINT, deliveryId: DELIVERY };
    expect(controller.topics()).toHaveLength(WEBHOOK_TOPICS.length);
    await controller.list({ ownerType: 'business', businessId: BUSINESS } as never);
    await controller.create(PRINCIPAL, {
      url: 'https://bi.example/',
      topics: ['gift.updated'],
    } as never);
    await controller.create(PRINCIPAL, {
      url: 'https://bi.example/',
      topics: ['gift.updated'],
      description: 'BI',
    } as never);
    await controller.update(PRINCIPAL, params as never, { url: 'https://x.example/' } as never);
    await controller.rotate(PRINCIPAL, params as never);
    await controller.remove(PRINCIPAL, params as never);
    await controller.deliveries(params as never, {} as never);
    await controller.delivery(params as never);
    await controller.redeliver(PRINCIPAL, params as never);
    expect(calls[0]).toEqual(['listAll', { ownerType: 'business', businessId: BUSINESS }]);
    expect(calls[1]).toEqual([
      'create',
      { type: 'platform' },
      { url: 'https://bi.example/', description: null, topics: ['gift.updated'] },
      admin,
    ]);
    expect(calls[2]?.[2]).toMatchObject({ description: 'BI' });
    expect(calls.slice(3)).toEqual([
      ['update', any, ENDPOINT, { url: 'https://x.example/' }, admin],
      ['rotate', any, ENDPOINT, admin],
      ['remove', any, ENDPOINT, admin],
      ['deliveries', any, ENDPOINT, {}],
      ['delivery', any, ENDPOINT, DELIVERY],
      ['redeliver', any, ENDPOINT, DELIVERY, admin],
    ]);
  });
});

describe('updateOf', () => {
  it('keeps only the fields that were sent', () => {
    expect(updateOf({} as never)).toEqual({});
    expect(
      updateOf({
        url: 'https://x/',
        topics: ['gift.redeemed'],
        status: 'active',
        description: undefined,
      } as never),
    ).toEqual({ url: 'https://x/', topics: ['gift.redeemed'], status: 'active' });
  });
});

const refuse = (error: unknown) =>
  translateWebhookError(async () => {
    throw error;
  });

describe('translateWebhookError', () => {
  it('maps each reason to its status, carrying field errors only when there are some', async () => {
    const notFound: unknown = await refuse(new WebhookRejectedError('not_found', 'No.')).catch(
      (e: unknown) => e,
    );
    expect(notFound).toBeInstanceOf(NotFoundException);
    expect((notFound as NotFoundException).getResponse()).toEqual({
      message: 'No.',
      reason: 'not_found',
    });
    const invalid: unknown = await refuse(invalidWebhook('url', 'too_big', 'Long.')).catch(
      (e: unknown) => e,
    );
    expect(invalid).toBeInstanceOf(UnprocessableEntityException);
    expect((invalid as UnprocessableEntityException).getResponse()).toMatchObject({
      reason: 'invalid',
      fieldErrors: [{ field: 'url', code: 'too_big', message: 'Long.' }],
    });
    await expect(refuse(new WebhookRejectedError('flag', 'Off.'))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(refuse(new WebhookRejectedError('limit_reached', 'Full.'))).rejects.toThrow(
      ConflictException,
    );
    await expect(refuse(new WebhookRejectedError('wrong_state', 'Busy.'))).rejects.toThrow(
      ConflictException,
    );
  });

  it('lets anything else through, and answers a success', async () => {
    await expect(refuse(new Error('database'))).rejects.toThrow('database');
    expect(await translateWebhookError(async () => 3)).toBe(3);
  });
});
