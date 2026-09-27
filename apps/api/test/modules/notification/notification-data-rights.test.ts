/**
 * `NotificationDataRightsContributor` (`AUTH-6`, P12 · P34): what an erasure
 * removes from both stores, and what an export carries — preferences, inbox
 * and devices, never a push token, never the delivery log.
 */

import { describe, expect, it } from 'vitest';

import { NotificationDataRightsContributor } from '../../../src/modules/notification/notification-data-rights.contributor.js';
import type { DataRightsContributor } from '../../../src/infra/data-rights/data-rights.types.js';

const USER = '11111111-1111-4111-8111-111111111111';
const AT = new Date('2026-09-01T12:00:00.000Z');

function harness(options: { logIds?: (string | null)[]; affected?: number | undefined } = {}) {
  const executed: { cql: string; params: unknown[] }[] = [];
  const deletes: unknown[] = [];
  const logIds = options.logIds ?? [];
  const cassandra = {
    for: (keyspace: string) => {
      expect(keyspace).toBe('core');
      return {
        rows: async () => logIds.map((id) => ({ get: () => id })),
        execute: async (cql: string, params: unknown[]) => {
          executed.push({ cql, params });
        },
      };
    },
  };
  const repository = (rows: unknown[]) => ({
    delete: async (where: unknown) => {
      deletes.push(where);
      return { affected: options.affected };
    },
    find: async () => rows,
  });
  const preferences = repository([
    {
      category: 'social',
      email: true,
      sms: false,
      push: true,
      inbox: true,
      marketingOptIn: false,
      updatedAt: AT,
    },
  ]);
  const inbox = repository([
    {
      templateKey: 'events.reminder',
      category: 'events',
      title: 'Tomorrow',
      body: 'See you there',
      createdAt: AT,
      readAt: null,
    },
    {
      templateKey: 'events.reminder',
      category: 'events',
      title: 'Today',
      body: 'Soon',
      createdAt: AT,
      readAt: AT,
    },
  ]);
  const devices = { eraseFor: async () => 2 };
  const deviceStore = {
    listFor: async () => [
      {
        id: 'dev-1',
        platform: 'ios',
        deviceName: 'Phone',
        appVersion: '1.0',
        locale: 'en-GB',
        tokenHash: 'abcdef0123456789abcdef',
        token: 'SECRET-PUSH-TOKEN',
        createdAt: AT,
        lastSeenAt: AT,
        disabledAt: null,
        disabledReason: null,
      },
    ],
  };
  let registered: DataRightsContributor | undefined;
  const registry = {
    register: (contributor: DataRightsContributor) => {
      registered = contributor;
    },
  };
  const contributor = new NotificationDataRightsContributor(
    inbox as never,
    preferences as never,
    cassandra as never,
    devices as never,
    deviceStore as never,
    registry as never,
  );
  contributor.onModuleInit();
  if (registered === undefined) throw new Error('nothing registered');
  return { registered, executed, deletes };
}

describe('NotificationDataRightsContributor', () => {
  it('registers under its module name', () => {
    expect(harness().registered.name).toBe('notification');
  });

  it('erases the inbox, preferences, devices and every delivery-log partition', async () => {
    const h = harness({ logIds: ['n-1', 'n-1', 'n-2', null], affected: 3 });
    const outcome = await h.registered.erase(USER);
    expect(outcome).toEqual({
      removed: {
        inbox_items: 3,
        notification_preferences: 3,
        device_tokens: 2,
        notification_log: 4,
      },
    });
    expect(h.deletes).toEqual([{ userId: USER }, { userId: USER }]);
    // One delete per distinct send, then the recipient's own partition.
    expect(h.executed.map((call) => call.params)).toEqual([['n-1'], ['n-2'], [USER]]);
  });

  it('reports zeroes for an account with nothing left', async () => {
    const h = harness({ affected: undefined });
    expect(await h.registered.erase(USER)).toEqual({
      removed: {
        inbox_items: 0,
        notification_preferences: 0,
        device_tokens: 2,
        notification_log: 0,
      },
    });
    expect(h.executed).toHaveLength(1);
  });

  it('exports what the subject would recognise, never a push token', async () => {
    const section = await harness().registered.exportFor(USER);
    expect(section).toMatchObject({
      preferences: [{ category: 'social', updatedAt: AT.toISOString() }],
      inbox: [
        { title: 'Tomorrow', readAt: null },
        { title: 'Today', readAt: AT.toISOString() },
      ],
      devices: [{ platform: 'ios', deviceName: 'Phone', disabledAt: null }],
    });
    const text = JSON.stringify(section);
    expect(text).not.toContain('SECRET-PUSH-TOKEN');
    expect(text).not.toContain('dev-1');
  });
});
