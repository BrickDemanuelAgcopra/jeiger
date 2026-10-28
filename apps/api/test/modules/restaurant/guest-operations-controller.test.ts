/**
 * P97b's routers (`RST-2`; ADR-131): which Guest Manager routes add something
 * the add-on sells (`@Requires('guest_manager')`) and which only read or finish
 * work (none) — asserted route by route, because the `@Requires` sweep knows
 * only that *some* gate is present — and that each hands its service what the
 * request said. Then the inbound SMS webhook, against Telnyx's Ed25519 signature.
 */

import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { InboundSmsRegistry } from '../../../src/modules/notification/inbound/inbound-sms.registry.js';
import { TelnyxInboundController } from '../../../src/modules/notification/inbound/telnyx-inbound.controller.js';
import { BusinessReservationsController } from '../../../src/modules/restaurant/business-reservations.controller.js';
import { GuestOperationsController } from '../../../src/modules/restaurant/guest-manager/guest-operations.controller.js';
import { KioskController } from '../../../src/modules/restaurant/kiosk/kiosk.controller.js';
import { RestaurantRejectedError } from '../../../src/modules/restaurant/restaurant.errors.js';
import { inboundMessageBody, telnyxHeaders, telnyxTestKey } from '../../support/telnyx-signing.js';
import { BUSINESS, HOST } from './support/restaurant-suite-harness.js';

const ID = 'dddddddd-0000-4000-8000-00000000dddd';
const GUEST_ID = 'a'.repeat(32);

function requiresOf(handler: keyof GuestOperationsController): unknown {
  return Reflect.getMetadata(REQUIRES_KEY, GuestOperationsController.prototype[handler]);
}

describe('the Guest Manager’s other router', () => {
  it('asks for the add-on on exactly what the add-on sells', () => {
    const gated: (keyof GuestOperationsController)[] = [
      'saveGuest',
      'captureEmail',
      'visitNote',
      'putSettings',
      'send',
      'createToGo',
    ];
    const open: (keyof GuestOperationsController)[] = [
      'guests',
      'guest',
      'forgetEmail',
      'getSettings',
      'settingsRules',
      'calendar',
      'daily',
      'thread',
      'toGoOrders',
      'actToGo',
    ];
    const handlers = Object.getOwnPropertyNames(GuestOperationsController.prototype).filter(
      (name) => name !== 'constructor',
    );
    expect([...gated, ...open].toSorted()).toEqual(handlers.toSorted());
    for (const handler of gated) expect(requiresOf(handler), handler).toBe('guest_manager');
    for (const handler of open) expect(requiresOf(handler), handler).toBeUndefined();
    // Copying a shift is a shift write, gated as P81's shifts are.
    expect(
      Reflect.getMetadata(REQUIRES_KEY, BusinessReservationsController.prototype.copyShift),
    ).toBe('reservations');
  });

  it('hands each service the business, the body and who is acting', async () => {
    const guestbook = {
      list: vi.fn(async () => ({ items: [], total: 0 })),
      get: vi.fn(async () => ({})),
      saveProfile: vi.fn(async () => ({})),
      captureEmail: vi.fn(async () => ({})),
      forgetEmail: vi.fn(async () => ({})),
      setVisitNote: vi.fn(async () => ({})),
    };
    const texts = { thread: vi.fn(async () => []), send: vi.fn(async () => ({})) };
    const toGo = {
      list: vi.fn(async () => []),
      create: vi.fn(async () => ({})),
      act: vi.fn(async () => ({})),
    };
    const settings = {
      get: vi.fn(async () => ({})),
      put: vi.fn(async () => ({})),
      rules: vi.fn(async () => ({})),
    };
    const reports = { calendar: vi.fn(async () => ({})), daily: vi.fn(async () => ({})) };
    const controller = new GuestOperationsController(
      guestbook as never,
      texts as never,
      toGo as never,
      settings as never,
      reports as never,
    );
    const principal = { id: HOST } as never;
    const body = { any: 'body' } as never;

    // A query DTO's unsent fields are own `undefined`s; the service gets only what was sent.
    await controller.guests(BUSINESS, { search: 'Ada', limit: undefined } as never);
    expect(guestbook.list).toHaveBeenCalledWith(BUSINESS, { search: 'Ada' });
    await controller.guest(BUSINESS, GUEST_ID);
    expect(guestbook.get).toHaveBeenCalledWith(BUSINESS, GUEST_ID);
    await controller.saveGuest(BUSINESS, GUEST_ID, principal, body);
    expect(guestbook.saveProfile).toHaveBeenCalledWith(BUSINESS, GUEST_ID, body, HOST);
    await controller.captureEmail(BUSINESS, GUEST_ID, principal, body);
    expect(guestbook.captureEmail).toHaveBeenCalledWith(BUSINESS, GUEST_ID, body, HOST);
    await controller.forgetEmail(BUSINESS, GUEST_ID, principal);
    expect(guestbook.forgetEmail).toHaveBeenCalledWith(BUSINESS, GUEST_ID, HOST);
    await controller.visitNote(BUSINESS, ID, body);
    expect(guestbook.setVisitNote).toHaveBeenCalledWith(BUSINESS, ID, body);

    await controller.getSettings(BUSINESS);
    expect(settings.get).toHaveBeenCalledWith(BUSINESS);
    await controller.settingsRules(BUSINESS);
    expect(settings.rules).toHaveBeenCalledWith();
    await controller.putSettings(BUSINESS, principal, body);
    expect(settings.put).toHaveBeenCalledWith(BUSINESS, body, HOST);

    await controller.calendar(BUSINESS, { from: '2026-06-01', to: '2026-06-30' });
    expect(reports.calendar).toHaveBeenCalledWith(BUSINESS, {
      from: '2026-06-01',
      to: '2026-06-30',
    });
    await controller.daily(BUSINESS, { date: undefined } as never);
    expect(reports.daily).toHaveBeenCalledWith(BUSINESS, {});

    await controller.thread(BUSINESS, { subjectType: 'to_go', subjectId: ID });
    expect(texts.thread).toHaveBeenCalledWith(BUSINESS, { subjectType: 'to_go', subjectId: ID });
    await controller.send(BUSINESS, principal, body);
    expect(texts.send).toHaveBeenCalledWith(BUSINESS, body, HOST);

    await controller.toGoOrders(BUSINESS, { status: 'ready' });
    expect(toGo.list).toHaveBeenCalledWith(BUSINESS, { status: 'ready' });
    await controller.createToGo(BUSINESS, principal, body);
    expect(toGo.create).toHaveBeenCalledWith(BUSINESS, body, HOST);
    await controller.actToGo(BUSINESS, ID, body);
    expect(toGo.act).toHaveBeenCalledWith(BUSINESS, ID, body);
  });

  it('answers the daily cap with 429 and a closed window with 409', async () => {
    const texts = {
      send: vi
        .fn()
        .mockRejectedValueOnce(new RestaurantRejectedError('text_limit', 'Cap.', { dailyCap: 1 }))
        .mockRejectedValueOnce(new RestaurantRejectedError('text_window_closed', 'Closed.')),
    };
    const controller = new GuestOperationsController(
      {} as never,
      texts as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      controller.send(BUSINESS, { id: HOST } as never, {} as never),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      controller.send(BUSINESS, { id: HOST } as never, {} as never),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('routes a kiosk party’s place through the authenticated kiosk', async () => {
    const kiosks = { partyStatus: vi.fn(async () => ({ partyId: ID })) };
    const controller = new KioskController(kiosks as never);
    const kiosk = { id: 'k' } as never;
    await controller.party(kiosk, { headers: {} } as never, ID);
    expect(kiosks.partyStatus).toHaveBeenCalledWith(kiosk, ID, expect.any(Object));
  });
});

describe('the inbound SMS webhook (Telnyx, TASK-111)', () => {
  const KEY = telnyxTestKey();
  const NOW = Date.parse('2026-10-25T10:05:00.000Z');
  const AT = Math.floor(NOW / 1000);
  const BODY = inboundMessageBody({ id: 'msg-0123', from: '+447700900777', text: 'On our way' });

  function controllerWith(publicKey: string | undefined) {
    const registry = new InboundSmsRegistry();
    const handler = { name: 'test', handle: vi.fn(async () => true) };
    registry.register(handler);
    const env = {
      optional: (key: string) => (key === 'TELNYX_PUBLIC_KEY' ? publicKey : undefined),
    };
    return {
      controller: new TelnyxInboundController(env as never, registry, () => NOW),
      handler,
      registry,
    };
  }

  it('hands a message signed by Telnyx to the registry', async () => {
    const { controller, handler } = controllerWith(KEY.publicKeyBase64);
    await expect(
      controller.telnyx({ rawBody: BODY }, telnyxHeaders(KEY, BODY, AT)),
    ).resolves.toEqual({ received: true });
    expect(handler.handle).toHaveBeenCalledWith({
      from: '+447700900777',
      body: 'On our way',
      providerMessageId: 'msg-0123',
      receivedAt: expect.any(Date),
    });
  });

  it('refuses a forged, tampered, re-keyed or unsigned delivery with 403, and dispatches nothing', async () => {
    const { controller, handler } = controllerWith(KEY.publicKeyBase64);
    const signed = telnyxHeaders(KEY, BODY, AT);
    const tampered = Buffer.from(BODY.toString('utf8').replace('On our way', 'Tampered'), 'utf8');
    for (const [body, headers] of [
      [tampered, signed],
      [BODY, telnyxHeaders(telnyxTestKey(), BODY, AT)],
      [BODY, { ...signed, 'telnyx-signature-ed25519': 'forged' }],
      [BODY, { ...signed, 'telnyx-timestamp': String(AT + 1) }],
      [BODY, {}],
      [undefined, signed],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one forged delivery at a time.
      await expect(controller.telnyx({ rawBody: body }, headers)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
    expect(handler.handle).not.toHaveBeenCalled();
  });

  it('refuses a correctly signed delivery outside the 300 s window, either way', async () => {
    const { controller, handler } = controllerWith(KEY.publicKeyBase64);
    for (const at of [AT - 301, AT + 301]) {
      // oxlint-disable-next-line no-await-in-loop -- one stale delivery at a time.
      await expect(
        controller.telnyx({ rawBody: BODY }, telnyxHeaders(KEY, BODY, at)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    // The edge of the window is inside it.
    await expect(
      controller.telnyx({ rawBody: BODY }, telnyxHeaders(KEY, BODY, AT - 300)),
    ).resolves.toEqual({ received: true });
    expect(handler.handle).toHaveBeenCalledTimes(1);
  });

  it('is unavailable where no public key is deployed, or a malformed one', async () => {
    for (const key of [undefined, 'not-a-key']) {
      const { controller } = controllerWith(key);
      // oxlint-disable-next-line no-await-in-loop -- one deployment at a time.
      await expect(
        controller.telnyx({ rawBody: BODY }, telnyxHeaders(KEY, BODY, AT)),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    }
  });

  it('answers every other verified event, or a reply with no sender, without dispatching it', async () => {
    const { controller, handler } = controllerWith(KEY.publicKeyBase64);
    for (const body of [
      inboundMessageBody({ id: 'm2', from: '+447700900777', text: 'x', eventType: 'message.sent' }),
      inboundMessageBody({ id: 'm3', from: 'not-a-number', text: 'x' }),
      Buffer.from('not json', 'utf8'),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one event at a time.
      await expect(
        controller.telnyx({ rawBody: body }, telnyxHeaders(KEY, body, AT)),
      ).resolves.toEqual({ received: false });
    }
    expect(handler.handle).not.toHaveBeenCalled();
  });

  it('offers a message to each handler in turn, and one name only once', async () => {
    const registry = new InboundSmsRegistry();
    const first = { name: 'a', handle: vi.fn(async () => false) };
    const second = { name: 'b', handle: vi.fn(async () => true) };
    registry.register(first);
    registry.register(second);
    expect(() => registry.register({ name: 'a', handle: async () => true })).toThrow(
      /already registered/u,
    );
    const message = { from: '+1', body: 'x', providerMessageId: 'SM', receivedAt: new Date() };
    await expect(registry.dispatch(message)).resolves.toBe('b');
    second.handle.mockResolvedValueOnce(false);
    await expect(registry.dispatch(message)).resolves.toBeNull();
  });
});
