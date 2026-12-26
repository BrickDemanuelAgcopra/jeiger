/**
 * The four controllers' own logic.
 *
 * The routes and their OpenAPI document are covered by
 * `notification-routes.e2e.test.ts`; what cannot be reached through HTTP until
 * P10 authenticates and P13 grants a role is what the handlers *do* — which is
 * where the interesting decisions are: the catalogue/row merge in the admin
 * list, the "not yours" 404 in the inbox, and the GET/POST split on unsubscribe.
 */

import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { EnvService } from '../../../src/env/env.service.js';
import { AdminNotificationTemplatesController } from '../../../src/modules/notification/admin-notification-templates.controller.js';
import { currentUserId, optionalUserId } from '../../../src/modules/notification/current-user.js';
import { MeNotificationPreferencesController } from '../../../src/modules/notification/me-notification-preferences.controller.js';
import { MeNotificationsController } from '../../../src/modules/notification/me-notifications.controller.js';
import type { InboxService } from '../../../src/modules/notification/inbox.service.js';
import type { TemplateRow } from '../../../src/modules/notification/notification.types.js';
import type { PreferencesService } from '../../../src/modules/notification/preferences.service.js';
import type { SuppressionService } from '../../../src/modules/notification/suppression.service.js';
import type { TemplateStore } from '../../../src/modules/notification/template-store.service.js';
import { UnsubscribeController } from '../../../src/modules/notification/unsubscribe.controller.js';
import {
  createUnsubscribeToken,
  type UnsubscribePayload,
} from '../../../src/modules/notification/unsubscribe-token.js';

const USER = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const authenticated = { user: { id: USER } };

/*
 * ---------------------------------------------------------------------------
 * currentUserId
 * ---------------------------------------------------------------------------
 */

describe('currentUserId', () => {
  it('reads the id P10 will attach', () => {
    expect(currentUserId(authenticated)).toBe(USER);
    expect(optionalUserId(authenticated)).toBe(USER);
  });

  it('refuses an unauthenticated request, which is every request until P10', () => {
    expect(() => currentUserId({})).toThrow(UnauthorizedException);
    expect(() => currentUserId({ user: {} })).toThrow(UnauthorizedException);
    expect(() => currentUserId({ user: { id: '' } })).toThrow(UnauthorizedException);
    expect(optionalUserId({})).toBeUndefined();
  });
});

/*
 * ---------------------------------------------------------------------------
 * /me/notifications
 * ---------------------------------------------------------------------------
 */

function inboxController(marked = true) {
  const calls: unknown[][] = [];
  const inbox = {
    list: async (userId: string, limit: number, before?: Date) => {
      calls.push(['list', userId, limit, before]);
      return {
        items: [
          {
            id: 'i1',
            templateKey: 'account.registration',
            category: 'account' as const,
            title: 'Welcome',
            body: 'Hi',
            linkWeb: null,
            linkApp: null,
            createdAt: '2026-09-07T10:00:00.000Z',
            readAt: null,
          },
        ],
        unread: 3,
        nextCursor: null,
      };
    },
    markRead: async (userId: string, id: string) => {
      calls.push(['markRead', userId, id]);
      return marked;
    },
    markAllRead: async (userId: string) => {
      calls.push(['markAllRead', userId]);
      return 4;
    },
  } as unknown as InboxService;

  return { controller: new MeNotificationsController(inbox), calls };
}

describe('MeNotificationsController', () => {
  it('lists the caller’s own inbox with the unread count', async () => {
    const { controller, calls } = inboxController();
    const page = await controller.list(authenticated, {});

    expect(page.items).toHaveLength(1);
    expect(page.unread).toBe(3);
    expect(calls[0]).toEqual(['list', USER, 20, undefined]);
  });

  it('passes the keyset cursor through as a Date', async () => {
    const { controller, calls } = inboxController();
    await controller.list(authenticated, { limit: 5, before: '2026-09-07T10:00:00.000Z' });
    expect(calls[0]).toEqual(['list', USER, 5, new Date('2026-09-07T10:00:00.000Z')]);
  });

  it('scopes a read receipt to the caller', async () => {
    const { controller, calls } = inboxController();
    await controller.markRead(authenticated, { id: 'i1' });
    expect(calls[0]).toEqual(['markRead', USER, 'i1']);
  });

  it('answers 404 for an item that is not the caller’s, or is already read', async () => {
    // The same answer for both, so the route is not an existence oracle.
    const { controller } = inboxController(false);
    await expect(controller.markRead(authenticated, { id: 'i9' })).rejects.toThrow(
      NotFoundException,
    );
  });

  it('reports how many items marking everything read changed', async () => {
    const { controller } = inboxController();
    expect(await controller.markAllRead(authenticated)).toEqual({ marked: 4 });
  });
});

/*
 * ---------------------------------------------------------------------------
 * /me/notification-preferences
 * ---------------------------------------------------------------------------
 */

function preferencesController() {
  const saved: unknown[] = [];
  const preferences = {
    forUser: async () => [
      {
        category: 'dating' as const,
        email: true,
        sms: false,
        push: true,
        inbox: true,
        marketingOptIn: false,
      },
    ],
    set: async (userId: string, preference: unknown) => void saved.push([userId, preference]),
  } as unknown as PreferencesService;
  return { controller: new MeNotificationPreferencesController(preferences), saved };
}

describe('MeNotificationPreferencesController', () => {
  it('returns the whole grid', async () => {
    const { controller } = preferencesController();
    const result = await controller.list(authenticated);
    expect(result.preferences[0]).toEqual({
      category: 'dating',
      email: true,
      sms: false,
      push: true,
      inbox: true,
      marketingOptIn: false,
    });
  });

  it('writes one family and answers with the refreshed grid', async () => {
    // One family per call: a full-document write from a stale screen would
    // silently revert a change made on another device.
    const { controller, saved } = preferencesController();
    const body = {
      category: 'dating' as const,
      email: false,
      sms: false,
      push: false,
      inbox: true,
      marketingOptIn: false,
    };

    const result = await controller.set(authenticated, body);

    expect(saved).toEqual([[USER, body]]);
    expect(result.preferences).toHaveLength(1);
  });
});

/*
 * ---------------------------------------------------------------------------
 * /admin/notifications/templates
 * ---------------------------------------------------------------------------
 */

const STORED: TemplateRow = {
  key: 'account.verification',
  channel: 'email',
  locale: 'en',
  subject: 'Verify',
  body: 'Hi',
  deepLinkTpl: null,
  enabled: true,
  sender: null,
  delayPolicy: { kind: 'immediate' },
  audienceRule: {},
  frequencyCap: null,
  throttle: null,
  version: 2,
  updatedBy: null,
  updatedAt: '2026-09-07T10:00:00.000Z',
};

/** The acting administrator, as P13's `JwtAuthGuard` puts it on the request. */
const TEMPLATE_ADMIN = {
  id: 'ad000000-0000-4000-8000-00000000000b',
  userType: 'consumer' as const,
  status: 'active' as const,
  emailVerified: true,
  phoneVerified: true,
  sessionId: '5e551000-0000-4000-8000-00000000000b',
  roles: ['super_admin'],
  impersonatedBy: null,
};

function adminController(rows: TemplateRow[] = [STORED], removed = true) {
  const writes: unknown[][] = [];
  const store = {
    allRows: async () => rows,
    rowsFor: async (key: string) => rows.filter((row) => row.key === key),
    rowFor: async (key: string, channel: string, locale: string) =>
      rows.find((row) => row.key === key && row.channel === channel && row.locale === locale),
    set: async (...args: unknown[]) => {
      writes.push(['set', ...args]);
      return { version: 3 };
    },
    remove: async (...args: unknown[]) => {
      writes.push(['remove', ...args]);
      return removed;
    },
  } as unknown as TemplateStore;
  return { controller: new AdminNotificationTemplatesController(store), writes };
}

describe('AdminNotificationTemplatesController', () => {
  it('lists a catalogued template with no row at all, marked unstored', async () => {
    // A template a deploy added but a seed has not reached must be visible, not
    // absent.
    const { controller } = adminController([]);
    const all = await controller.list();

    const registration = all.find(
      (entry) => entry.key === 'account.registration' && entry.channel === 'email',
    );
    expect(registration).toMatchObject({ stored: false, enabled: false, version: 0, body: '' });
  });

  it('carries the catalogue’s own metadata, which is not in the row', async () => {
    const { controller } = adminController([]);
    const otp = (await controller.list()).find((entry) => entry.key === 'account.otp');
    expect(otp).toMatchObject({
      category: 'account',
      transactional: true,
      placeholder: false,
    });
    expect(otp?.variables).toEqual(['code', 'expiresInMinutes']);
    expect(otp?.source).toContain('P09');
  });

  it('marks a template whose copy belongs to a later prompt as a placeholder', async () => {
    const { controller } = adminController([]);
    // `new.event_invitation` was this example until P46 shipped its copy,
    // `new.rps_challenge` until P60 did, `new.gift_received` until P76,
    // `business.lead` until P80 and `business.reservation_confirmed` until P81.
    const pending = (await controller.list()).find(
      (entry) => entry.key === 'business.ad_threshold',
    );
    expect(pending).toMatchObject({ placeholder: true, transactional: false, enabled: false });
  });

  it('lists one entry per stored locale of a translated template', async () => {
    const { controller } = adminController([
      STORED,
      { ...STORED, locale: 'fr', subject: 'Vérifier' },
    ]);
    const verification = (await controller.list()).filter(
      (entry) => entry.key === 'account.verification' && entry.channel === 'email',
    );
    expect(verification.map((entry) => entry.locale).toSorted()).toEqual(['en', 'fr']);
  });

  it('returns every stored row for one key', async () => {
    const { controller } = adminController();
    const rows = await controller.findOne({ key: 'account.verification' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: 2, stored: true });
  });

  it('fills in the defaults for a write that omits the optional fields', async () => {
    const { controller, writes } = adminController();
    await controller.set(
      TEMPLATE_ADMIN,
      { key: 'account.verification', channel: 'email', locale: 'en' },
      { body: 'New', enabled: true },
    );

    expect(writes[0]?.[2]).toEqual({
      subject: '',
      body: 'New',
      deepLinkTpl: null,
      enabled: true,
      sender: null,
      delayPolicy: { kind: 'immediate' },
      audienceRule: {},
      frequencyCap: null,
      throttle: null,
    });
  });

  it('takes only an address as an email’s sender, and any sender id for SMS (TASK-299)', async () => {
    const { controller, writes } = adminController();
    const write = (channel: 'email' | 'sms', sender: string) =>
      controller.set(
        TEMPLATE_ADMIN,
        { key: 'account.verification', channel, locale: 'en' },
        { body: 'New', enabled: true, sender },
      );

    for (const sender of ['JEIGER <no-reply@jeiger.com>', 'JEIGER', 'a@b.com, c@d.com']) {
      // oxlint-disable-next-line no-await-in-loop -- three refusals in order
      const refused = await write('email', sender).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(BadRequestException);
      expect((refused as BadRequestException).getResponse()).toMatchObject({
        fieldErrors: [{ path: 'sender', code: 'invalid' }],
      });
    }
    expect(writes).toEqual([]);

    await write('email', 'events@jeiger.com');
    await write('sms', 'JEIGER');
    expect(writes.map((call) => (call[2] as { sender: string }).sender)).toEqual([
      'events@jeiger.com',
      'JEIGER',
    ]);
  });

  it('answers 404 when deleting a row that does not exist', async () => {
    const { controller } = adminController([], false);
    await expect(
      controller.remove(TEMPLATE_ADMIN, {
        key: 'account.verification',
        channel: 'sms',
        locale: 'en',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('passes the acting administrator through to the audit row (P13)', async () => {
    const { controller, writes } = adminController();
    await controller.remove(TEMPLATE_ADMIN, {
      key: 'account.verification',
      channel: 'email',
      locale: 'en',
    });
    expect(writes[0]?.[2]).toBe(TEMPLATE_ADMIN.id);
  });
});

/*
 * ---------------------------------------------------------------------------
 * /notifications/unsubscribe
 * ---------------------------------------------------------------------------
 */

describe('UnsubscribeController', () => {
  const SECRET = 'unsubscribe-secret';
  const payload: UnsubscribePayload = {
    addressHash: 'a'.repeat(64),
    channel: 'email',
    templateKey: 'dating.profile_activity',
    userId: USER,
  };

  function unsubscribeControllerHarness() {
    const suppressed: unknown[][] = [];
    const optedOut: unknown[][] = [];
    const controller = new UnsubscribeController(
      {
        suppressHash: async (...args: unknown[]) => void suppressed.push(args),
      } as unknown as SuppressionService,
      {
        optOutOfChannel: async (...args: unknown[]) => void optedOut.push(args),
      } as unknown as PreferencesService,
      { get: () => SECRET } as unknown as EnvService,
    );
    return { controller, suppressed, optedOut };
  }

  it('previews without changing anything', async () => {
    // Mail clients and corporate link scanners fetch every URL in a message; a
    // GET that unsubscribed would unsubscribe people who never clicked.
    const { controller, suppressed, optedOut } = unsubscribeControllerHarness();
    const token = createUnsubscribeToken(payload, SECRET);

    const result = controller.preview({ token });

    expect(result).toMatchObject({ unsubscribed: false, channel: 'email' });
    expect(suppressed).toHaveLength(0);
    expect(optedOut).toHaveLength(0);
  });

  it('suppresses the address and mutes the user’s own preferences on POST', async () => {
    const { controller, suppressed, optedOut } = unsubscribeControllerHarness();
    const token = createUnsubscribeToken(payload, SECRET);

    const result = await controller.unsubscribe({ token }, {});

    expect(result).toMatchObject({ unsubscribed: true, channel: 'email' });
    expect(suppressed).toEqual([
      ['email', payload.addressHash, 'unsubscribe', payload.templateKey],
    ]);
    expect(optedOut).toEqual([[USER, 'email']]);
  });

  it('works for a recipient with no account, which is what the hash is for', async () => {
    const { controller, suppressed, optedOut } = unsubscribeControllerHarness();
    const { userId: _ignored, ...anonymous } = payload;
    await controller.unsubscribe({ token: createUnsubscribeToken(anonymous, SECRET) }, {});

    expect(suppressed).toHaveLength(1);
    expect(optedOut).toHaveLength(0);
  });

  it('accepts the token in the body, which is where a one-click POST may put it', async () => {
    const { controller, suppressed } = unsubscribeControllerHarness();
    const token = createUnsubscribeToken(payload, SECRET);
    await controller.unsubscribe({ token: 'ignored' }, { token });
    expect(suppressed).toHaveLength(1);
  });

  it('refuses a forged or malformed token with one indistinguishable answer', async () => {
    // Telling an anonymous forger which part of their token was wrong is an
    // oracle.
    const { controller } = unsubscribeControllerHarness();
    expect(() => controller.preview({ token: 'forged' })).toThrow(BadRequestException);
    await expect(controller.unsubscribe({ token: 'forged' }, {})).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      controller.unsubscribe({ token: createUnsubscribeToken(payload, 'a-different-secret') }, {}),
    ).rejects.toThrow(BadRequestException);
  });

  it('accepts and ignores the RFC 8058 form field', async () => {
    // Declared on the DTO so `forbidNonWhitelisted` does not answer 400 to every
    // Gmail and Yahoo recipient.
    const { controller, suppressed } = unsubscribeControllerHarness();
    const token = createUnsubscribeToken(payload, SECRET);
    await controller.unsubscribe({ token }, { 'List-Unsubscribe': 'One-Click' });
    expect(suppressed).toHaveLength(1);
  });
});
