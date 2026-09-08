/**
 * The nine content catalogs (feature map §35).
 *
 * Two decisions are worth testing and the rest is CRUD:
 *
 * 1. **A locale falls back once.** A key the requested locale has no row for
 *    takes the platform default's row, and a key it does have wins — so a
 *    half-translated catalogue renders as a whole one rather than as gaps.
 * 2. **The default locale is `notification.default_locale`**, not a key of this
 *    module's own. A second answer to "what language do we write in" is a
 *    second answer waiting to disagree with the first.
 */

import { describe, expect, it } from 'vitest';
import { FindOperator, type DataSource, type EntityManager } from 'typeorm';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import {
  CatalogItemKeyTakenError,
  CatalogItemNotFoundError,
  CatalogService,
} from '../../../src/modules/taxonomy/catalogs/catalog.service.js';
import { CatalogItemRow } from '../../../src/modules/taxonomy/entities/catalog-item.entity.js';
import type { TaxonomyEvents } from '../../../src/modules/taxonomy/taxonomy.events.js';
import { FakeConfigStore, RecordingAudit, RecordingTaxonomyEvents } from './support/fakes.js';

function item(
  key: string,
  locale: string,
  overrides: Partial<CatalogItemRow> = {},
): CatalogItemRow {
  return Object.assign(new CatalogItemRow(), {
    id: `${key}-${locale}`,
    catalog: 'interests' as const,
    key,
    locale,
    label: `${key} (${locale})`,
    description: null,
    position: 0,
    status: 'active' as const,
    metadata: {},
    updatedBy: null,
    createdAt: new Date('2026-09-08T00:00:00.000Z'),
    updatedAt: new Date('2026-09-08T00:00:00.000Z'),
    ...overrides,
  });
}

interface Harness {
  readonly service: CatalogService;
  readonly rows: CatalogItemRow[];
  readonly config: FakeConfigStore;
  readonly events: RecordingTaxonomyEvents;
  readonly audit: RecordingAudit;
}

function harness(initial: CatalogItemRow[] = []): Harness {
  const rows = [...initial];
  const config = new FakeConfigStore();
  const events = new RecordingTaxonomyEvents();
  const audit = new RecordingAudit();

  const repository = {
    find: async ({
      where,
    }: {
      where?: { catalog?: string; locale?: FindOperator<string>; status?: string };
    } = {}) =>
      rows.filter((row) => {
        if (where?.catalog !== undefined && row.catalog !== where.catalog) return false;
        if (where?.status !== undefined && row.status !== where.status) return false;
        // `In([...])` arrives as a `FindOperator`; its values are public.
        const locales = where?.locale?.value;
        return locales === undefined || locales.includes(row.locale);
      }),
    findOne: async ({
      where,
    }: {
      where: { id?: string; catalog?: string; key?: string; locale?: string };
    }) =>
      rows.find((row) =>
        where.id === undefined
          ? row.catalog === where.catalog && row.key === where.key && row.locale === where.locale
          : row.id === where.id,
      ) ?? null,
    create: (row: Partial<CatalogItemRow>) => Object.assign(new CatalogItemRow(), row),
    save: async (row: CatalogItemRow) => {
      const saved = Object.assign(new CatalogItemRow(), row, {
        id: row.id ?? `generated-${String(rows.length)}`,
        createdAt: row.createdAt ?? new Date(),
        updatedAt: new Date(),
      });
      const index = rows.findIndex((candidate) => candidate.id === saved.id);
      if (index === -1) rows.push(saved);
      else rows[index] = saved;
      return saved;
    },
    delete: async (where: { id: string }) => {
      const index = rows.findIndex((row) => row.id === where.id);
      if (index !== -1) rows.splice(index, 1);
    },
  };

  const manager = { getRepository: () => repository } as unknown as EntityManager;
  const dataSource = {
    getRepository: () => repository,
    transaction: async <T>(work: (scoped: EntityManager) => Promise<T>) => work(manager),
  } as unknown as DataSource;

  const service = new CatalogService(
    dataSource,
    config as unknown as ConfigStore,
    audit as unknown as AuditService,
    events as unknown as TaxonomyEvents,
  );

  return { service, rows, config, events, audit };
}

describe('serving a catalogue', () => {
  it('answers nothing on a fresh installation, because the catalogues ship empty', async () => {
    const { service } = harness();
    await expect(service.items('interests')).resolves.toEqual([]);
  });

  it('prefers the requested locale and falls back once for a key it has not translated', async () => {
    const { service, config } = harness([
      item('hiking', 'en', { position: 0 }),
      item('hiking', 'de', { position: 0, label: 'Wandern' }),
      item('sailing', 'en', { position: 1 }),
    ]);
    config.set('notification.default_locale', 'en');

    const german = await service.items('interests', 'de');
    expect(german.map((entry) => entry.label)).toEqual(['Wandern', 'sailing (en)']);
  });

  it('uses `notification.default_locale` when the caller names none', async () => {
    const { service, config } = harness([item('hiking', 'en')]);
    config.set('notification.default_locale', 'en');

    await expect(service.items('interests')).resolves.toHaveLength(1);
    expect(config.reads).toContain('notification.default_locale');
  });

  it('never serves a disabled item', async () => {
    const { service, config } = harness([item('hiking', 'en', { status: 'disabled' })]);
    config.set('notification.default_locale', 'en');

    await expect(service.items('interests')).resolves.toEqual([]);
  });

  it('orders by position then label', async () => {
    const { service, config } = harness([
      item('sailing', 'en', { position: 2 }),
      item('hiking', 'en', { position: 1 }),
    ]);
    config.set('notification.default_locale', 'en');

    await expect(service.items('interests')).resolves.toMatchObject([
      { key: 'hiking' },
      { key: 'sailing' },
    ]);
  });
});

describe('writing one', () => {
  it('creates, audits and announces with the row’s identity in the detail', async () => {
    const { service, audit, events } = harness();

    await service.create(
      { catalog: 'snooze_statuses', key: 'travelling', locale: 'en', label: 'Travelling' },
      'admin-1',
    );

    expect(audit.rows.at(0)?.action).toBe('taxonomy.catalog_item.create');
    expect(events.published.at(0)).toMatchObject({
      entityType: 'catalog_item',
      detail: { catalog: 'snooze_statuses', key: 'travelling', locale: 'en' },
    });
  });

  it('refuses a key that already exists in that catalogue and locale', async () => {
    const { service } = harness([item('hiking', 'en')]);

    await expect(
      service.create({ catalog: 'interests', key: 'hiking', locale: 'en', label: 'Hiking' }, null),
    ).rejects.toBeInstanceOf(CatalogItemKeyTakenError);

    // Another locale is another row, which is what makes translation additive.
    await expect(
      service.create({ catalog: 'interests', key: 'hiking', locale: 'de', label: 'Wandern' }, null),
    ).resolves.toMatchObject({ locale: 'de' });
  });

  it('edits copy, order, state and metadata, and leaves the identity alone', async () => {
    const { service, rows } = harness([item('hiking', 'en')]);

    const updated = await service.update(
      'hiking-en',
      { label: 'Hillwalking', status: 'disabled', metadata: { severity: 2 } },
      'admin-1',
    );

    expect(updated).toMatchObject({
      label: 'Hillwalking',
      status: 'disabled',
      metadata: { severity: 2 },
      catalog: 'interests',
      key: 'hiking',
      locale: 'en',
    });
    expect(rows.at(0)?.updatedBy).toBe('admin-1');
  });

  it('removes an item and audits its before state', async () => {
    const { service, rows, audit } = harness([item('hiking', 'en')]);

    await service.remove('hiking-en', 'admin-1');
    expect(rows).toEqual([]);
    expect(audit.rows.at(0)?.action).toBe('taxonomy.catalog_item.delete');
  });

  it('refuses an id that names nothing', async () => {
    const { service } = harness();

    await expect(service.update('nope', { label: 'x' }, null)).rejects.toBeInstanceOf(
      CatalogItemNotFoundError,
    );
    await expect(service.remove('nope', null)).rejects.toBeInstanceOf(CatalogItemNotFoundError);
  });
});
