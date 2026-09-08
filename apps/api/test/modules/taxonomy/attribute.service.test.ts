/**
 * `attribute_groups → attributes → attribute_options` (`TAX-3`).
 *
 * Two things are worth testing here and the rest is CRUD:
 *
 * 1. **The tree is served in three queries, not `1 + n + n·m`.** P21's indexer
 *    and the filter panel both want all of it, so a per-attribute round trip
 *    would be a cost paid on every listing form.
 * 2. **A patch cannot leave an attribute with a filter it cannot execute.**
 *    `AttributeUpdateSchema` catches the case where the payload states both
 *    halves; the service catches the one where it states a mapping and relies
 *    on the stored type, which is the only place both are known — and it is the
 *    case a console actually produces, because a form that edits the mapping
 *    does not resend the type.
 */

import { describe, expect, it } from 'vitest';
import { FindOperator, type DataSource, type EntityManager } from 'typeorm';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import {
  AttributeFilterMismatchError,
  AttributeGroupNotFoundError,
  AttributeKeyTakenError,
  AttributeNotFoundError,
  AttributeOptionNotFoundError,
  AttributeService,
} from '../../../src/modules/taxonomy/attributes/attribute.service.js';
import { AttributeGroupRow } from '../../../src/modules/taxonomy/entities/attribute-group.entity.js';
import { AttributeOptionRow } from '../../../src/modules/taxonomy/entities/attribute-option.entity.js';
import { AttributeRow } from '../../../src/modules/taxonomy/entities/attribute.entity.js';
import type { TaxonomyEvents } from '../../../src/modules/taxonomy/taxonomy.events.js';
import { RecordingAudit, RecordingTaxonomyEvents } from './support/fakes.js';

const AMENITIES = 'gggggggg-0000-4000-8000-000000000001';
const PARKING = 'gggggggg-0000-4000-8000-000000000002';
const WIFI = 'hhhhhhhh-0000-4000-8000-000000000001';

const NOW = new Date('2026-09-08T00:00:00.000Z');

/**
 * Does this row satisfy a TypeORM `where`?
 *
 * `In([...])` arrives as a `FindOperator`, whose values are read through its
 * public `value` getter rather than by reaching into the instance.
 */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([field, value]) => {
    if (value instanceof FindOperator) return (value.value as unknown[]).includes(row[field]);
    return row[field] === value;
  });
}

/** Three tables, one in-memory store; `find` counts calls so the fan-out is checkable. */
class FakeStore {
  groups: AttributeGroupRow[] = [];
  attributes: AttributeRow[] = [];
  options: AttributeOptionRow[] = [];
  readonly finds: string[] = [];

  addGroup(id: string, key: string): AttributeGroupRow {
    const row = Object.assign(new AttributeGroupRow(), {
      id,
      key,
      label: key,
      description: null,
      position: 0,
      status: 'active' as const,
      createdAt: NOW,
      updatedAt: NOW,
    });
    this.groups.push(row);
    return row;
  }

  addAttribute(id: string, groupId: string, key: string, overrides: Partial<AttributeRow> = {}) {
    const row = Object.assign(new AttributeRow(), {
      id,
      groupId,
      key,
      label: key,
      type: 'boolean' as const,
      filterMapping: null,
      position: 0,
      status: 'active' as const,
      createdAt: NOW,
      updatedAt: NOW,
      ...overrides,
    });
    this.attributes.push(row);
    return row;
  }

  addOption(id: string, attributeId: string, key: string): AttributeOptionRow {
    const row = Object.assign(new AttributeOptionRow(), {
      id,
      attributeId,
      key,
      label: key,
      position: 0,
      status: 'active' as const,
      createdAt: NOW,
      updatedAt: NOW,
    });
    this.options.push(row);
    return row;
  }

  asDataSource(): DataSource {
    const collectionFor = (target: unknown): { rows: unknown[]; name: string } => {
      if (target === AttributeGroupRow) return { rows: this.groups, name: 'groups' };
      if (target === AttributeRow) return { rows: this.attributes, name: 'attributes' };
      return { rows: this.options, name: 'options' };
    };

    const repositoryFor = (target: unknown): unknown => {
      const { rows, name } = collectionFor(target);

      return {
        find: async ({ where }: { where?: Record<string, unknown> } = {}) => {
          this.finds.push(name);
          return where === undefined
            ? [...rows]
            : rows.filter((row) => matches(row as Record<string, unknown>, where));
        },
        findOne: async ({ where }: { where: Record<string, unknown> }) =>
          rows.find((row) => matches(row as Record<string, unknown>, where)) ?? null,
        create: (row: Record<string, unknown>) => row,
        save: async (row: Record<string, unknown>) => {
          // The database supplies these two on an insert; the fake does the
          // same, because every mapper reads them back.
          const saved = {
            createdAt: NOW,
            updatedAt: NOW,
            ...row,
            id: row.id ?? `generated-${String(rows.length)}`,
          };
          const index = rows.findIndex(
            (candidate) => (candidate as Record<string, unknown>).id === saved.id,
          );
          if (index === -1) rows.push(saved);
          else rows[index] = saved;
          return saved;
        },
        update: async (where: { id: string }, changes: Record<string, unknown>) => {
          const row = rows.find((candidate) => (candidate as { id: string }).id === where.id) as
            Record<string, unknown> | undefined;
          if (row !== undefined) Object.assign(row, changes);
        },
        delete: async (where: { id: string }) => {
          const index = rows.findIndex((row) => (row as { id: string }).id === where.id);
          if (index !== -1) rows.splice(index, 1);
        },
      };
    };

    const manager = { getRepository: repositoryFor } as unknown as EntityManager;

    return {
      getRepository: repositoryFor,
      transaction: async <T>(work: (scoped: EntityManager) => Promise<T>) => work(manager),
    } as unknown as DataSource;
  }
}

function harness(): {
  service: AttributeService;
  store: FakeStore;
  events: RecordingTaxonomyEvents;
} {
  const store = new FakeStore();
  const events = new RecordingTaxonomyEvents();

  const service = new AttributeService(
    store.asDataSource(),
    new RecordingAudit() as unknown as AuditService,
    events as unknown as TaxonomyEvents,
  );

  return { service, store, events };
}

describe('the tree', () => {
  it('is three queries whatever the number of attributes', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addGroup(PARKING, 'parking');
    store.addAttribute(WIFI, AMENITIES, 'wifi');
    store.addAttribute('a2', AMENITIES, 'outdoor_seating');
    store.addAttribute('a3', PARKING, 'street');
    store.addOption('o1', 'a3', 'free');

    const tree = await service.tree();

    expect(store.finds).toEqual(['groups', 'attributes', 'options']);
    expect(tree).toHaveLength(2);
    expect(tree[0]?.attributes).toHaveLength(2);
    expect(tree[1]?.attributes[0]?.options).toHaveLength(1);
  });

  it('answers nothing rather than querying on when there are no groups', async () => {
    const { service, store } = harness();
    await expect(service.tree()).resolves.toEqual([]);
    expect(store.finds).toEqual(['groups']);
  });

  it('narrows to the families one category claims', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addGroup(PARKING, 'parking');

    const tree = await service.tree({ groupIds: [PARKING] });
    expect(tree.map((group) => group.key)).toEqual(['parking']);
  });
});

describe('the filter mapping', () => {
  it('refuses a patch that leaves a filter the stored type cannot execute', async () => {
    // The case a console actually produces: the form edits the mapping and does
    // not resend the type, so the schema cannot see both halves.
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addAttribute(WIFI, AMENITIES, 'wifi', { type: 'boolean' });

    await expect(
      service.updateAttribute(
        WIFI,
        {
          filterMapping: {
            field: 'attributes.wifi',
            kind: 'range',
            control: 'slider',
            position: 0,
          },
        },
        null,
      ),
    ).rejects.toBeInstanceOf(AttributeFilterMismatchError);
  });

  it('refuses a patch that changes the type out from under a stored mapping', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addAttribute(WIFI, AMENITIES, 'wifi', {
      type: 'boolean',
      filterMapping: { field: 'attributes.wifi', kind: 'boolean', control: 'toggle', position: 0 },
    });

    await expect(service.updateAttribute(WIFI, { type: 'number' }, null)).rejects.toBeInstanceOf(
      AttributeFilterMismatchError,
    );
  });

  it('accepts a patch that changes both halves together', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addAttribute(WIFI, AMENITIES, 'wifi', { type: 'boolean' });

    await expect(
      service.updateAttribute(
        WIFI,
        {
          type: 'number',
          filterMapping: {
            field: 'attributes.capacity',
            kind: 'range',
            control: 'slider',
            position: 0,
          },
        },
        null,
      ),
    ).resolves.toMatchObject({ type: 'number' });
  });

  it('accepts clearing the mapping on any type', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addAttribute(WIFI, AMENITIES, 'wifi', {
      type: 'boolean',
      filterMapping: { field: 'attributes.wifi', kind: 'boolean', control: 'toggle', position: 0 },
    });

    await expect(
      service.updateAttribute(WIFI, { filterMapping: null }, null),
    ).resolves.toMatchObject({ filterMapping: null });
  });
});

describe('keys and lifecycle', () => {
  it('keeps an attribute key unique platform-wide', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addGroup(PARKING, 'parking');
    store.addAttribute(WIFI, AMENITIES, 'wifi');

    await expect(
      service.createAttribute(
        { groupId: PARKING, key: 'wifi', label: 'Wi-Fi', type: 'boolean' },
        null,
      ),
    ).rejects.toBeInstanceOf(AttributeKeyTakenError);
  });

  it('keeps an option key unique per attribute, and only per attribute', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addAttribute(WIFI, AMENITIES, 'wifi');
    store.addAttribute('a2', AMENITIES, 'parking');
    store.addOption('o1', WIFI, 'free');

    await expect(
      service.createOption(WIFI, { key: 'free', label: 'Free' }, null),
    ).rejects.toBeInstanceOf(AttributeKeyTakenError);
    await expect(
      service.createOption('a2', { key: 'free', label: 'Free' }, null),
    ).resolves.toMatchObject({ key: 'free' });
  });

  it('announces every write so P21 can reindex what changed', async () => {
    const { service, store, events } = harness();
    store.addGroup(AMENITIES, 'amenities');

    await service.createAttribute(
      { groupId: AMENITIES, key: 'wifi', label: 'Wi-Fi', type: 'boolean' },
      'admin-1',
    );

    expect(events.published.at(0)).toMatchObject({
      entityType: 'attribute',
      action: 'taxonomy.attribute.create',
      actorId: 'admin-1',
    });
  });

  it('refuses to touch an attribute that does not exist', async () => {
    const { service } = harness();

    await expect(service.updateAttribute(WIFI, { label: 'x' }, null)).rejects.toBeInstanceOf(
      AttributeNotFoundError,
    );
    await expect(service.removeAttribute(WIFI, null)).rejects.toBeInstanceOf(
      AttributeNotFoundError,
    );
  });

  it('creates, edits and removes a group, writing only what was sent', async () => {
    const { service, store, events } = harness();

    const created = await service.createGroup(
      { key: 'parking', label: 'Parking', description: 'Where to leave a car', position: 2 },
      'admin-1',
    );
    expect(created).toMatchObject({ key: 'parking', position: 2 });

    const edited = await service.updateGroup(created.id, { label: 'Parking & access' }, null);
    expect(edited).toMatchObject({ label: 'Parking & access', key: 'parking' });

    await service.removeGroup(created.id, null);
    expect(store.groups).toEqual([]);
    expect(events.published.map((entry) => entry.action)).toEqual([
      'taxonomy.attribute_group.create',
      'taxonomy.attribute_group.update',
      'taxonomy.attribute_group.delete',
    ]);
  });

  it('refuses a group key that is taken, including on an edit', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addGroup(PARKING, 'parking');

    await expect(
      service.createGroup({ key: 'amenities', label: 'Amenities' }, null),
    ).rejects.toBeInstanceOf(AttributeKeyTakenError);
    await expect(service.updateGroup(PARKING, { key: 'amenities' }, null)).rejects.toBeInstanceOf(
      AttributeKeyTakenError,
    );
    // Keeping its own key is not a clash.
    await expect(service.updateGroup(PARKING, { key: 'parking' }, null)).resolves.toMatchObject({
      key: 'parking',
    });
  });

  it('refuses to touch a group or an option that does not exist', async () => {
    const { service } = harness();

    await expect(service.updateGroup(AMENITIES, { label: 'x' }, null)).rejects.toBeInstanceOf(
      AttributeGroupNotFoundError,
    );
    await expect(service.removeGroup(AMENITIES, null)).rejects.toBeInstanceOf(
      AttributeGroupNotFoundError,
    );
    await expect(service.updateOption('o-nope', { label: 'x' }, null)).rejects.toBeInstanceOf(
      AttributeOptionNotFoundError,
    );
    await expect(service.removeOption('o-nope', null)).rejects.toBeInstanceOf(
      AttributeOptionNotFoundError,
    );
  });

  it('refuses to create an attribute or an option under something that is not there', async () => {
    const { service } = harness();

    await expect(
      service.createAttribute(
        { groupId: AMENITIES, key: 'wifi', label: 'Wi-Fi', type: 'boolean' },
        null,
      ),
    ).rejects.toBeInstanceOf(AttributeGroupNotFoundError);
    await expect(
      service.createOption(WIFI, { key: 'free', label: 'Free' }, null),
    ).rejects.toBeInstanceOf(AttributeNotFoundError);
  });

  it('edits and removes an option, and moves an attribute between groups', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addGroup(PARKING, 'parking');
    store.addAttribute(WIFI, AMENITIES, 'wifi');
    store.addOption('o1', WIFI, 'free');

    await expect(
      service.updateOption(
        'o1',
        { label: 'Free of charge', position: 3, status: 'disabled' },
        null,
      ),
    ).resolves.toMatchObject({ label: 'Free of charge', position: 3, status: 'disabled' });

    await expect(service.updateAttribute(WIFI, { groupId: PARKING }, null)).resolves.toMatchObject({
      groupId: PARKING,
    });

    await service.removeOption('o1', null);
    expect(store.options).toEqual([]);

    await service.removeAttribute(WIFI, null);
    expect(store.attributes).toEqual([]);
  });

  it('refuses to move an attribute into a group that does not exist', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addAttribute(WIFI, AMENITIES, 'wifi');

    await expect(service.updateAttribute(WIFI, { groupId: PARKING }, null)).rejects.toBeInstanceOf(
      AttributeGroupNotFoundError,
    );
  });

  it('serves only the status a caller asked for', async () => {
    const { service, store } = harness();
    store.addGroup(AMENITIES, 'amenities');
    store.addAttribute(WIFI, AMENITIES, 'wifi', { status: 'disabled' });

    const active = await service.tree({ status: 'active' });
    expect(active[0]?.attributes).toEqual([]);
  });
});
