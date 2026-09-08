/**
 * The profile field catalogue as the API serves it (`PROF-3`).
 *
 * The catalogue's *contents* — the thirty fields and **the four limits P16
 * asks a test to assert (2/3/3/10)** — are `packages/contracts`, and are
 * asserted there and again in `profile-field-seed.test.ts` against the rows the
 * seeder actually writes. What is tested here is the service's two decisions:
 *
 * 1. **A hidden field is omitted, not flagged.** A client that received it
 *    would have to be trusted to leave it out, and a field a jurisdiction
 *    forbids collecting is not a field to put on the wire with a boolean beside
 *    it.
 * 2. **`required` in the response is the *resolved* one.** A field optional
 *    everywhere may be mandatory here, and returning both would leave a client
 *    guessing which one its own form obeys.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';
import type { ProfileFieldRegionRules } from '@jeiger/contracts';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import { ProfileFieldRow } from '../../../src/modules/profile/entities/profile-field.entity.js';
import {
  ProfileFieldNotFoundError,
  ProfileFieldService,
} from '../../../src/modules/profile/fields/profile-field.service.js';

const NO_RULES: ProfileFieldRegionRules = { hiddenIn: [], visibleOnlyIn: [], requiredIn: [] };

function field(key: string, overrides: Partial<ProfileFieldRow> = {}): ProfileFieldRow {
  return Object.assign(new ProfileFieldRow(), {
    id: `field-${key}`,
    key,
    type: 'single_select' as const,
    label: key,
    section: 'basics',
    required: false,
    filterable: true,
    premium: false,
    recSignal: false,
    visibilityDefault: 'public' as const,
    maxSelections: 1,
    unit: null,
    options: { source: 'inline' as const, options: [] },
    regionRules: NO_RULES,
    position: 0,
    status: 'active' as const,
    updatedBy: null,
    createdAt: new Date('2026-09-08T00:00:00.000Z'),
    updatedAt: new Date('2026-09-08T00:00:00.000Z'),
    ...overrides,
  });
}

interface Harness {
  readonly service: ProfileFieldService;
  readonly rows: ProfileFieldRow[];
  readonly audited: string[];
}

function harness(rows: ProfileFieldRow[]): Harness {
  const audited: string[] = [];

  const repository = {
    find: async () => rows.toSorted((left, right) => left.position - right.position),
    findOne: async ({ where }: { where: { id?: string; key?: string } }) =>
      rows.find((row) => (where.id === undefined ? row.key === where.key : row.id === where.id)) ??
      null,
    update: async (where: { id: string }, changes: Partial<ProfileFieldRow>) => {
      const row = rows.find((candidate) => candidate.id === where.id);
      if (row !== undefined) Object.assign(row, changes);
    },
  };

  const manager = { getRepository: () => repository } as unknown as EntityManager;

  const dataSource = {
    getRepository: () => repository,
    transaction: async <T>(work: (scoped: EntityManager) => Promise<T>) => work(manager),
  } as unknown as DataSource;

  const audit = {
    async record(record: { action: string }) {
      audited.push(record.action);
    },
  } as unknown as AuditService;

  return { service: new ProfileFieldService(dataSource, audit), rows, audited };
}

describe('what a client is offered', () => {
  it('omits a field hidden in this country rather than flagging it', async () => {
    const { service } = harness([
      field('gender'),
      field('ethnicity', { regionRules: { ...NO_RULES, hiddenIn: ['FR'] } }),
    ]);

    await expect(service.forCountry('FR')).resolves.toMatchObject([{ key: 'gender' }]);
    await expect(service.forCountry('BE')).resolves.toHaveLength(2);
  });

  it('omits an allow-listed field from a caller whose country is unknown', async () => {
    // Fail closed: the rule exists because a jurisdiction may forbid collecting
    // the answer at all, and geolocation being briefly unavailable is not a
    // reason to ask for it anyway.
    const { service } = harness([
      field('ethnicity', { regionRules: { ...NO_RULES, visibleOnlyIn: ['US'] } }),
    ]);

    await expect(service.forCountry(undefined)).resolves.toEqual([]);
    await expect(service.forCountry('US')).resolves.toHaveLength(1);
  });

  it('reports the resolved `required`, not the catalogue flag', async () => {
    const { service } = harness([
      field('opening_moves', { regionRules: { ...NO_RULES, requiredIn: ['CA'] } }),
    ]);

    await expect(service.forCountry('CA')).resolves.toMatchObject([{ required: true }]);
    await expect(service.forCountry('DE')).resolves.toMatchObject([{ required: false }]);
    // Unknown country: the obligation stands, for the reason stated in
    // `resolveProfileFieldForCountry`.
    await expect(service.forCountry(undefined)).resolves.toMatchObject([{ required: true }]);
  });

  it('omits a disabled field wherever it is asked about', async () => {
    const { service } = harness([field('star_sign', { status: 'disabled' })]);
    await expect(service.forCountry('US')).resolves.toEqual([]);
  });
});

describe('lookups', () => {
  it('finds a field by its catalogue key, which is what P18 will validate against', async () => {
    const { service } = harness([field('birthdate', { type: 'date', required: true })]);

    await expect(service.byKey('birthdate')).resolves.toMatchObject({ required: true });
    await expect(service.byKey('nope')).rejects.toBeInstanceOf(ProfileFieldNotFoundError);
  });

  it('refuses an id that names nothing', async () => {
    const { service } = harness([]);
    await expect(service.get('field-nope')).rejects.toBeInstanceOf(ProfileFieldNotFoundError);
  });
});

describe('editing a catalogue entry', () => {
  it('writes everything PROF-3 lists, and audits it', async () => {
    const { service, rows, audited } = harness([field('gender')]);

    const updated = await service.update(
      'field-gender',
      {
        premium: true,
        required: true,
        visibilityDefault: 'matches',
        maxSelections: 2,
        options: { source: 'inline', options: [{ key: 'woman', label: 'Woman', position: 0 }] },
        regionRules: { ...NO_RULES, hiddenIn: ['FR'] },
        status: 'disabled',
      },
      'admin-1',
    );

    expect(updated).toMatchObject({ premium: true, required: true, maxSelections: 2 });
    expect(rows[0]?.updatedBy).toBe('admin-1');
    expect(audited).toEqual(['profile.field.update']);
  });

  it('clears a nullable field when the payload sends null', async () => {
    const { service } = harness([
      field('height', { type: 'number', unit: 'cm', maxSelections: 1 }),
    ]);

    await expect(
      service.update('field-height', { unit: null, maxSelections: null }, null),
    ).resolves.toMatchObject({ unit: null, maxSelections: null });
  });

  it('refuses to edit a field that does not exist', async () => {
    const { service } = harness([]);
    await expect(service.update('field-nope', { premium: true }, null)).rejects.toBeInstanceOf(
      ProfileFieldNotFoundError,
    );
  });
});
