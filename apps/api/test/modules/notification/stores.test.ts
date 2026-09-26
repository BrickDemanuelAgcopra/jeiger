/**
 * The four services that own a table, plus the delivery log and the meter.
 *
 * The repository fakes here are the same shape as `config/support/fakes.ts`'s:
 * the point is to assert a *rule* — the locale ladder, "suppression always
 * wins", "a bad row degrades one template" — without measuring PostgreSQL. That
 * the SQL underneath is right is asserted against a real database in
 * `test/integration/notification.integration.test.ts`.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuditRecord } from '../../../src/modules/config/audit.service.js';
import { NotificationLogService } from '../../../src/modules/notification/notification-log.service.js';
import { NotificationMetrics } from '../../../src/modules/notification/notification-metrics.js';
import { PreferencesService } from '../../../src/modules/notification/preferences.service.js';
import { SuppressionService } from '../../../src/modules/notification/suppression.service.js';
import {
  auditEntityId,
  TemplateStore,
} from '../../../src/modules/notification/template-store.service.js';
import { addressHash } from '../../../src/modules/notification/address.js';
import type { NotificationTemplate } from '../../../src/modules/notification/entities/notification-template.entity.js';
import type { NotificationPreferenceRow } from '../../../src/modules/notification/entities/notification-preference.entity.js';
import type { SuppressionEntry } from '../../../src/modules/notification/entities/suppression-entry.entity.js';
import { FakeMeter } from './support/fakes.js';

/*
 * ---------------------------------------------------------------------------
 * TemplateStore
 * ---------------------------------------------------------------------------
 */

function templateRow(overrides: Partial<NotificationTemplate> = {}): NotificationTemplate {
  return {
    key: 'account.verification',
    channel: 'email',
    locale: 'en',
    subject: 'Verify',
    body: 'Hi {{displayName}}',
    deepLinkTpl: null,
    enabled: true,
    sender: null,
    delayPolicy: { kind: 'immediate' },
    audienceRule: {},
    frequencyCap: null,
    throttle: null,
    version: 1,
    updatedBy: null,
    updatedAt: new Date('2026-09-07T10:00:00.000Z'),
    ...overrides,
  } as NotificationTemplate;
}

class FakeTemplateRepository {
  rows: NotificationTemplate[] = [];
  findCalls = 0;

  async find(options?: {
    where?: { key: string; channel: string; locale: string }[] | { key?: string };
  }): Promise<NotificationTemplate[]> {
    this.findCalls += 1;
    const where = options?.where;
    if (where === undefined) return [...this.rows];
    if (Array.isArray(where)) {
      return this.rows.filter((row) =>
        where.some(
          (clause) =>
            row.key === clause.key &&
            row.channel === clause.channel &&
            row.locale === clause.locale,
        ),
      );
    }
    return this.rows.filter((row) => where.key === undefined || row.key === where.key);
  }

  async findOne(options: {
    where: { key: string; channel: string; locale: string };
  }): Promise<NotificationTemplate | null> {
    const { key, channel, locale } = options.where;
    return (
      this.rows.find(
        (row) => row.key === key && row.channel === channel && row.locale === locale,
      ) ?? null
    );
  }
}

function templateStore(rows: NotificationTemplate[], defaultLocale = 'en') {
  const repository = new FakeTemplateRepository();
  repository.rows = rows;
  const audits: AuditRecord[] = [];
  const queries: { sql: string; params: unknown[] }[] = [];

  const manager = {
    findOne: async (_entity: unknown, options: { where: Record<string, string> }) =>
      repository.findOne({ where: options.where as never }),
    query: async (sql: string, params: unknown[]) => {
      queries.push({ sql, params });
    },
    delete: async () => undefined,
  };

  const dataSource = {
    transaction: async <T>(work: (m: typeof manager) => Promise<T>) => work(manager),
  };

  const store = new TemplateStore(
    repository as never,
    dataSource as never,
    { get: async () => defaultLocale } as never,
    { record: async (record: AuditRecord) => void audits.push(record) } as never,
  );

  return { store, repository, audits, queries };
}

describe('TemplateStore.localeChain', () => {
  it('walks locale, then language, then the configured default', async () => {
    const { store } = templateStore([]);
    expect(await store.localeChain('fr-CA')).toEqual(['fr-CA', 'fr', 'en']);
  });

  it('does not repeat the language when the request is already one', async () => {
    const { store } = templateStore([]);
    expect(await store.localeChain('fr')).toEqual(['fr', 'en']);
  });

  it('does not repeat the default when the request already is it', async () => {
    const { store } = templateStore([]);
    expect(await store.localeChain('en')).toEqual(['en']);
  });

  it('is just the default for a recipient with no locale', async () => {
    const { store } = templateStore([]);
    expect(await store.localeChain(undefined)).toEqual(['en']);
    expect(await store.localeChain('')).toEqual(['en']);
  });

  it('follows the configured default rather than a hard-coded one', async () => {
    const { store } = templateStore([], 'pt-BR');
    expect(await store.localeChain('fr')).toEqual(['fr', 'pt-BR']);
  });
});

describe('TemplateStore.resolve', () => {
  it('prefers the exact locale', async () => {
    const { store } = templateStore([
      templateRow({ locale: 'en', subject: 'english' }),
      templateRow({ locale: 'fr-CA', subject: 'québécois' }),
      templateRow({ locale: 'fr', subject: 'français' }),
    ]);
    expect((await store.resolve('account.verification', 'email', 'fr-CA'))?.subject).toBe(
      'québécois',
    );
  });

  it('falls back to the language, then to the default', async () => {
    const { store } = templateStore([
      templateRow({ locale: 'en', subject: 'english' }),
      templateRow({ locale: 'fr', subject: 'français' }),
    ]);
    expect((await store.resolve('account.verification', 'email', 'fr-CA'))?.locale).toBe('fr');
    expect((await store.resolve('account.verification', 'email', 'de-DE'))?.locale).toBe('en');
  });

  it('uses one query for the whole ladder', async () => {
    // Three round-trips per channel per recipient is what turns a fan-out to
    // fifty people into a hundred and fifty queries.
    const { store, repository } = templateStore([templateRow()]);
    await store.resolve('account.verification', 'email', 'fr-CA');
    expect(repository.findCalls).toBe(1);
  });

  it('skips a disabled row and keeps walking the ladder', async () => {
    // An English row can serve a locale whose translation is still a placeholder.
    const { store } = templateStore([
      templateRow({ locale: 'fr', enabled: false, subject: 'français' }),
      templateRow({ locale: 'en', subject: 'english' }),
    ]);
    expect((await store.resolve('account.verification', 'email', 'fr'))?.locale).toBe('en');
  });

  it('skips a row whose body has never been written', async () => {
    const { store } = templateStore([
      templateRow({ locale: 'fr', body: '   ' }),
      templateRow({ locale: 'en', subject: 'english' }),
    ]);
    expect((await store.resolve('account.verification', 'email', 'fr'))?.locale).toBe('en');
  });

  it('resolves to nothing when every candidate is disabled', async () => {
    const { store } = templateStore([templateRow({ enabled: false })]);
    expect(await store.resolve('account.verification', 'email', 'en')).toBeUndefined();
  });

  it('treats a row that no longer parses as absent rather than failing the send', async () => {
    // One bad row costs one template, not every send that touches it.
    const { store } = templateStore([
      templateRow({ locale: 'fr', delayPolicy: { kind: 'eventually' } as never }),
      templateRow({ locale: 'en', subject: 'english' }),
    ]);
    expect((await store.resolve('account.verification', 'email', 'fr'))?.locale).toBe('en');
  });

  it('resolves per channel', async () => {
    const { store } = templateStore([templateRow({ channel: 'email' })]);
    expect(await store.resolve('account.verification', 'sms', 'en')).toBeUndefined();
  });
});

describe('TemplateStore reads for the admin console', () => {
  it('lists every stored row, ordered', async () => {
    const { store } = templateStore([templateRow({ locale: 'en' }), templateRow({ locale: 'fr' })]);
    expect((await store.allRows()).map((row) => row.locale)).toEqual(['en', 'fr']);
  });

  it('lists one key’s rows, and returns one addressed row', async () => {
    const { store } = templateStore([templateRow()]);
    expect(await store.rowsFor('account.verification')).toHaveLength(1);
    expect((await store.rowFor('account.verification', 'email', 'en'))?.version).toBe(1);
    expect(await store.rowFor('account.verification', 'sms', 'en')).toBeUndefined();
  });

  it('drops a row that no longer parses rather than serving half of it', async () => {
    const { store } = templateStore([
      templateRow({ delayPolicy: { kind: 'eventually' } as never }),
    ]);
    expect(await store.allRows()).toEqual([]);
    expect(await store.rowsFor('account.verification')).toEqual([]);
    expect(await store.rowFor('account.verification', 'email', 'en')).toBeUndefined();
  });

  it('carries the audit columns onto the row the console renders', async () => {
    const { store } = templateStore([templateRow({ updatedBy: 'a1' })]);
    expect(await store.rowFor('account.verification', 'email', 'en')).toMatchObject({
      updatedBy: 'a1',
      updatedAt: '2026-09-07T10:00:00.000Z',
    });
  });
});

describe('TemplateStore.set', () => {
  it('bumps the version and audits inside the same transaction', async () => {
    const { store, audits, queries } = templateStore([templateRow({ version: 3 })]);

    const result = await store.set(
      { key: 'account.verification', channel: 'email', locale: 'en' },
      {
        subject: 'New',
        body: 'New body',
        deepLinkTpl: null,
        enabled: true,
        sender: null,
        delayPolicy: { kind: 'immediate' },
        audienceRule: {},
        frequencyCap: null,
        throttle: null,
      },
      'admin-1',
    );

    expect(result.version).toBe(4);
    expect(result.before?.subject).toBe('Verify');
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('ON CONFLICT (key, channel, locale)');
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: 'admin-1',
      action: 'notification.template.set',
      entityType: 'notification_template',
      entityId: 'account.verification@email/en',
    });
  });

  it('reports no `before` for a row that did not exist', async () => {
    const { store } = templateStore([]);
    const result = await store.set(
      { key: 'account.verification', channel: 'sms', locale: 'en' },
      {
        subject: '',
        body: 'x',
        deepLinkTpl: null,
        enabled: false,
        sender: null,
        delayPolicy: { kind: 'immediate' },
        audienceRule: {},
        frequencyCap: null,
        throttle: null,
      },
      null,
    );
    expect(result).toEqual({ version: 1 });
  });

  it('serialises the three JSON columns as JSON, and nulls as SQL nulls', async () => {
    const { store, queries } = templateStore([]);
    await store.set(
      { key: 'account.verification', channel: 'email', locale: 'en' },
      {
        subject: 's',
        body: 'b',
        deepLinkTpl: '/x',
        enabled: true,
        sender: 'a@b.c',
        delayPolicy: { kind: 'batched', windowMinutes: 30 },
        audienceRule: { countries: ['CA'] },
        frequencyCap: null,
        throttle: { maxPerWindow: 10, windowMinutes: 60 },
      },
      null,
    );

    const params = queries[0]?.params ?? [];
    expect(params[8]).toBe('{"kind":"batched","windowMinutes":30}');
    expect(params[9]).toBe('{"countries":["CA"]}');
    expect(params[10]).toBeNull();
    expect(params[11]).toBe('{"maxPerWindow":10,"windowMinutes":60}');
  });
});

describe('TemplateStore.remove', () => {
  it('audits the deletion and reports true', async () => {
    const { store, audits } = templateStore([templateRow()]);
    expect(
      await store.remove({ key: 'account.verification', channel: 'email', locale: 'en' }, 'a1'),
    ).toBe(true);
    expect(audits[0]).toMatchObject({ action: 'notification.template.delete', after: null });
  });

  it('reports false — a 404 — when there was no row', async () => {
    const { store, audits } = templateStore([]);
    expect(
      await store.remove({ key: 'account.verification', channel: 'sms', locale: 'en' }, null),
    ).toBe(false);
    expect(audits).toHaveLength(0);
  });
});

describe('auditEntityId', () => {
  it('is the natural key, so an audit row names the exact template', () => {
    expect(auditEntityId({ key: 'account.otp', channel: 'sms', locale: 'en' })).toBe(
      'account.otp@sms/en',
    );
  });
});

/*
 * ---------------------------------------------------------------------------
 * PreferencesService
 * ---------------------------------------------------------------------------
 */

class FakePreferenceRepository {
  rows: NotificationPreferenceRow[] = [];

  async find(options: { where: { userId: string } }): Promise<NotificationPreferenceRow[]> {
    return this.rows.filter((row) => row.userId === options.where.userId);
  }

  async findOne(options: {
    where: { userId: string; category: string };
  }): Promise<NotificationPreferenceRow | null> {
    return (
      this.rows.find(
        (row) => row.userId === options.where.userId && row.category === options.where.category,
      ) ?? null
    );
  }
}

function preferenceRow(
  overrides: Partial<NotificationPreferenceRow> = {},
): NotificationPreferenceRow {
  return {
    userId: 'u1',
    category: 'dating',
    email: true,
    sms: true,
    push: true,
    inbox: true,
    marketingOptIn: false,
    updatedAt: new Date(),
    ...overrides,
  } as NotificationPreferenceRow;
}

function preferencesService(rows: NotificationPreferenceRow[] = []) {
  const repository = new FakePreferenceRepository();
  repository.rows = rows;
  return { service: new PreferencesService(repository as never), repository };
}

describe('PreferencesService', () => {
  it('returns all seven families, with defaults for anything never saved', async () => {
    const { service } = preferencesService([preferenceRow({ category: 'dating', push: false })]);
    const preferences = await service.forUser('u1');

    // Six §32 families and P90d's opt-in `marketing`.
    expect(preferences).toHaveLength(7);
    expect(preferences.find((preference) => preference.category === 'dating')?.push).toBe(false);
    expect(preferences.find((preference) => preference.category === 'events')).toEqual({
      category: 'events',
      email: true,
      sms: true,
      push: true,
      inbox: true,
      marketingOptIn: false,
    });
  });

  it('refuses the marketing family until the account opts in, whatever its channels say (P90d)', async () => {
    const fresh = preferencesService();
    expect(await fresh.service.allows('u1', 'marketing', 'email', false)).toBe('opted_out');
    expect(await fresh.service.allows('u1', 'marketing', 'push', false)).toBe('opted_out');
    // Every other family still needs only the channel.
    expect(await fresh.service.allows('u1', 'events', 'email', false)).toBe('allowed');

    const consented = preferencesService([
      preferenceRow({ category: 'marketing', marketingOptIn: true, push: false }),
    ]);
    expect(await consented.service.allows('u1', 'marketing', 'email', false)).toBe('allowed');
    // Consent is not a channel: an account that switched push off is not pushed.
    expect(await consented.service.allows('u1', 'marketing', 'push', false)).toBe('opted_out');
  });

  it('defaults marketing off and the channels on', async () => {
    const { service } = preferencesService();
    const account = (await service.forUser('u1')).find(
      (preference) => preference.category === 'account',
    );
    expect(account).toMatchObject({ email: true, marketingOptIn: false });
  });

  it('honours an opt-out for a non-transactional template', async () => {
    const { service } = preferencesService([preferenceRow({ category: 'dating', push: false })]);
    expect(await service.allows('u1', 'dating', 'push', false)).toBe('opted_out');
    expect(await service.allows('u1', 'dating', 'email', false)).toBe('allowed');
  });

  it('ignores the toggle for a transactional template', async () => {
    // A verification link the user cannot receive because they muted "account"
    // email makes the account unverifiable.
    const { service } = preferencesService([preferenceRow({ category: 'account', email: false })]);
    expect(await service.allows('u1', 'account', 'email', true)).toBe('allowed');
    expect(await service.allows('u1', 'account', 'email', false)).toBe('opted_out');
  });

  it('does not query at all for a transactional template', async () => {
    const { service, repository } = preferencesService();
    const findOne = vi.spyOn(repository, 'findOne');
    await service.allows('u1', 'account', 'email', true);
    expect(findOne).not.toHaveBeenCalled();
  });
});

/*
 * ---------------------------------------------------------------------------
 * SuppressionService
 * ---------------------------------------------------------------------------
 */

class FakeSuppressionRepository {
  rows: SuppressionEntry[] = [];
  failing = false;

  async findOne(options: {
    where: { channel: string; addressHash: string };
  }): Promise<SuppressionEntry | null> {
    if (this.failing) throw new Error('postgres is down');
    return (
      this.rows.find(
        (row) =>
          row.channel === options.where.channel && row.addressHash === options.where.addressHash,
      ) ?? null
    );
  }
}

function suppressionEntry(overrides: Partial<SuppressionEntry> = {}): SuppressionEntry {
  return {
    channel: 'email',
    addressHash: addressHash('email', 'ada@example.org'),
    reason: 'bounce',
    sourceTemplateKey: null,
    expiresAt: null,
    createdAt: new Date(),
    ...overrides,
  } as SuppressionEntry;
}

describe('SuppressionService.isSuppressed', () => {
  function suppressionService(rows: SuppressionEntry[] = []) {
    const repository = new FakeSuppressionRepository();
    repository.rows = rows;
    return { service: new SuppressionService(repository as never), repository };
  }

  it('is false for an address nobody has suppressed', async () => {
    const { service } = suppressionService();
    expect(await service.isSuppressed('email', 'ada@example.org')).toBe(false);
  });

  it('is true for a permanent entry', async () => {
    const { service } = suppressionService([suppressionEntry()]);
    expect(await service.isSuppressed('email', 'ada@example.org')).toBe(true);
  });

  it('normalises before hashing, so a differently-cased address still matches', async () => {
    const { service } = suppressionService([suppressionEntry()]);
    expect(await service.isSuppressed('email', '  Ada@Example.ORG ')).toBe(true);
  });

  it('is scoped per channel', async () => {
    // A phone number that unsubscribed from SMS has not unsubscribed from email.
    const { service } = suppressionService([suppressionEntry({ channel: 'sms' })]);
    expect(await service.isSuppressed('email', 'ada@example.org')).toBe(false);
  });

  it('lets a lapsed soft bounce through', async () => {
    const { service } = suppressionService([
      suppressionEntry({ expiresAt: new Date('2026-09-01T00:00:00.000Z') }),
    ]);
    expect(
      await service.isSuppressed('email', 'ada@example.org', new Date('2026-09-07T00:00:00.000Z')),
    ).toBe(false);
    expect(
      await service.isSuppressed('email', 'ada@example.org', new Date('2026-08-01T00:00:00.000Z')),
    ).toBe(true);
  });

  it('lets the message through when the read fails', async () => {
    // Uncomfortable but right: failing closed means a database blip stops every
    // verification email in the system.
    const { service, repository } = suppressionService();
    repository.failing = true;
    expect(await service.isSuppressed('email', 'ada@example.org')).toBe(false);
  });
});

/*
 * ---------------------------------------------------------------------------
 * NotificationLogService
 * ---------------------------------------------------------------------------
 */

function notificationLog(
  failing = false,
  stored: Record<string, unknown>[] = [],
): {
  service: NotificationLogService;
  batches: { query: string; params: unknown[] }[][];
  reads: { cql: string; params: readonly unknown[] }[];
} {
  const batches: { query: string; params: unknown[] }[][] = [];
  const reads: { cql: string; params: readonly unknown[] }[] = [];
  const cassandra = {
    for: () => ({
      batch: async (statements: { query: string; params: unknown[] }[]) => {
        if (failing) throw new Error('cassandra is down');
        batches.push(statements);
      },
      rows: async (cql: string, params: readonly unknown[]) => {
        reads.push({ cql, params });
        return stored;
      },
    }),
  };
  return { service: new NotificationLogService(cassandra as never), batches, reads };
}

describe('NotificationLogService', () => {
  const entry = {
    notificationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    recipientKey: 'u1',
    templateKey: 'account.verification',
    category: 'account',
    channel: 'email' as const,
    locale: 'en',
    outcome: 'sent' as const,
    provider: 'smtp',
    attempt: 1,
    address: 'Ada@Example.org',
    sentAt: new Date('2026-09-07T10:00:00.000Z'),
  };

  it('writes both tables in one batch', async () => {
    const { service, batches } = notificationLog();
    await service.record(entry);

    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(2);
    expect(batches[0]?.[0]?.query).toContain('INSERT INTO notification_log ');
    expect(batches[0]?.[1]?.query).toContain('INSERT INTO notification_log_by_id');
  });

  it('hashes the address and never stores it', async () => {
    const { service, batches } = notificationLog();
    await service.record(entry);

    const params = batches[0]?.[0]?.params ?? [];
    expect(params).toContain(addressHash('email', 'Ada@Example.org'));
    expect(params.some((value) => String(value).includes('@'))).toBe(false);
  });

  it('records a refusal as fully as a success', async () => {
    const { service, batches } = notificationLog();
    await service.record({ ...entry, outcome: 'suppressed', provider: 'none', attempt: 0 });
    expect(batches[0]?.[0]?.params).toContain('suppressed');
  });

  it('never throws, because a lost log line must not cause a second email', async () => {
    const { service } = notificationLog(true);
    await expect(service.record(entry)).resolves.toBeUndefined();
  });

  it('reads every channel’s outcome for one send, by partition', async () => {
    const { service, reads } = notificationLog(false, [{ channel: 'email', outcome: 'sent' }]);
    const rows = await service.findByNotificationId(entry.notificationId);

    expect(rows).toEqual([{ channel: 'email', outcome: 'sent' }]);
    expect(reads[0]?.cql).toContain('notification_log_by_id WHERE notification_id = ?');
    expect(reads[0]?.params).toEqual([entry.notificationId]);
  });

  it('slices one recipient’s partition, letting Cassandra apply the limit', async () => {
    const { service, reads } = notificationLog(false, [{ outcome: 'sent' }]);
    await service.findByRecipient('u1', 10);

    expect(reads[0]?.cql).toContain('WHERE recipient_key = ? LIMIT ?');
    expect(reads[0]?.params).toEqual(['u1', 10]);
  });

  it('copies a driver row into a plain object', async () => {
    // A `types.Row` carries the driver's own accessors; a caller that
    // JSON-serialises one gets those as well as the columns.
    class DriverRow {
      channel = 'email';
    }
    const { service } = notificationLog(false, [new DriverRow() as never]);
    const [row] = await service.findByNotificationId('n1');
    expect(row).toEqual({ channel: 'email' });
    expect(row).not.toBeInstanceOf(DriverRow);
  });

  it('writes a null address hash when there was no destination', async () => {
    const { service, batches } = notificationLog();
    const { address: _ignored, ...withoutAddress } = entry;
    await service.record({ ...withoutAddress, outcome: 'no_address' });
    expect(batches[0]?.[0]?.params).toContain(null);
  });
});

/*
 * ---------------------------------------------------------------------------
 * NotificationMetrics
 * ---------------------------------------------------------------------------
 */

describe('NotificationMetrics', () => {
  it('records delivery success by provider — the P09 prompt’s metric', () => {
    const meter = new FakeMeter();
    const metrics = new NotificationMetrics(meter as never);

    metrics.recordDelivery({
      channel: 'email',
      provider: 'sendgrid',
      outcome: 'sent',
      template: 'account.verification',
    });

    expect(meter.added).toEqual([
      {
        name: 'jeiger.notification.deliveries',
        value: 1,
        attributes: {
          channel: 'email',
          provider: 'sendgrid',
          outcome: 'sent',
          template: 'account.verification',
        },
      },
    ]);
  });

  it('records how long a provider call took', () => {
    const meter = new FakeMeter();
    new NotificationMetrics(meter as never).recordProviderDuration(42, {
      channel: 'sms',
      provider: 'twilio',
      outcome: 'sent',
    });
    expect(meter.recorded[0]).toMatchObject({
      name: 'jeiger.notification.provider.duration',
      value: 42,
    });
  });

  it('carries only bounded attributes, so the series count stays small', () => {
    const meter = new FakeMeter();
    const metrics = new NotificationMetrics(meter as never);
    metrics.recordDelivery({
      channel: 'email',
      provider: 'smtp',
      outcome: 'failed',
      template: 'account.otp',
    });
    // A recipient id or an error message here would make one series per user.
    for (const key of Object.keys(meter.added[0]?.attributes ?? {})) {
      expect(['channel', 'provider', 'outcome', 'template']).toContain(key);
    }
  });

  it('works without a MeterProvider, so a process without telemetry still runs', () => {
    expect(() =>
      new NotificationMetrics().recordDelivery({
        channel: 'email',
        provider: 'smtp',
        outcome: 'sent',
        template: 't',
      }),
    ).not.toThrow();
  });
});
