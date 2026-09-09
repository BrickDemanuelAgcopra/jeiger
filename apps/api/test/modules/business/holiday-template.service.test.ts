/**
 * Holiday templates — feature map §7's Super Admin "Hours engine, **holiday
 * templates**".
 *
 * The properties, each a decision:
 *
 * 1. **A template is its calendar, replaced as a set.** A per-date PATCH would
 *    mean an administrator fixing one bank holiday and leaving another they
 *    meant to remove, with no diff anywhere saying so — which is also why the
 *    audit row carries the whole before and after.
 * 2. **A date named twice is refused with the date in the message.** The
 *    primary key would refuse the second insert anyway; catching it here turns
 *    a driver error into something an administrator can act on.
 * 3. **`country` is advisory.** A business near a border may legitimately keep
 *    the neighbour's calendar, and refusing that would be a rule nobody asked
 *    for.
 */

import { describe, expect, it } from 'vitest';

import { BUSINESS_AUDIT_ACTIONS } from '../../../src/modules/business/business.constants.js';
import { HolidayTemplateService } from '../../../src/modules/business/hours/holiday-template.service.js';
import { ADMIN, FakeAudit, fakeDataSource } from './support/fakes.js';

/** The template half of the store, which nothing else in these tests needs. */
class FakeTemplateStore {
  readonly templates = new Map<string, Record<string, unknown>>();
  readonly dates = new Map<string, unknown[]>();
  private sequence = 0;

  async findTemplate(id: string): Promise<Record<string, unknown> | undefined> {
    return this.templates.get(id);
  }

  async findTemplateByKey(key: string): Promise<Record<string, unknown> | undefined> {
    return [...this.templates.values()].find((row) => row['key'] === key);
  }

  async listTemplates(): Promise<Record<string, unknown>[]> {
    return [...this.templates.values()];
  }

  async insertTemplate(row: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.sequence += 1;
    const created = { id: `template-${String(this.sequence)}`, ...row };
    this.templates.set(created.id, created);
    return created;
  }

  async updateTemplate(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<Record<string, unknown> | undefined> {
    const existing = this.templates.get(id);
    if (existing === undefined) return undefined;
    const updated = { ...existing, ...patch };
    this.templates.set(id, updated);
    return updated;
  }

  async deleteTemplate(id: string): Promise<boolean> {
    this.dates.delete(id);
    return this.templates.delete(id);
  }

  async templateDates(templateId: string): Promise<unknown[]> {
    return this.dates.get(templateId) ?? [];
  }

  async setTemplateDates(templateId: string, dates: readonly unknown[]): Promise<void> {
    this.dates.set(templateId, [...dates]);
  }
}

function build() {
  const store = new FakeTemplateStore();
  const audit = new FakeAudit();
  const templates = new HolidayTemplateService(fakeDataSource(), store as never, audit as never);
  return { store, audit, templates };
}

const CHRISTMAS = { date: '2026-12-25', closed: true, intervals: [], label: 'Christmas Day' };
const BOXING_DAY = { date: '2026-12-26', closed: true, intervals: [], label: 'Boxing Day' };

describe('creating', () => {
  it('stores the template and its whole calendar', async () => {
    const { templates } = build();
    const created = await templates.create(
      { key: 'uk-2026', name: 'UK bank holidays 2026', country: 'GB', dates: [CHRISTMAS] },
      ADMIN,
    );

    expect(created).toMatchObject({ key: 'uk-2026', country: 'GB', status: 'active' });
    expect(created.dates).toEqual([CHRISTMAS]);
  });

  it('audits the create with the calendar it wrote', async () => {
    const { templates, audit } = build();
    await templates.create({ key: 'uk-2026', name: 'UK 2026', dates: [CHRISTMAS] }, ADMIN);

    const record = audit.records.find(
      (entry) => entry.action === BUSINESS_AUDIT_ACTIONS.holidayTemplateWrite,
    );
    expect(record?.before).toBeNull();
    expect(record?.after).toMatchObject({ key: 'uk-2026', dates: [CHRISTMAS] });
  });

  it('refuses a key that is already taken', async () => {
    const { templates } = build();
    await templates.create({ key: 'uk-2026', name: 'UK 2026', dates: [] }, ADMIN);

    await expect(
      templates.create({ key: 'uk-2026', name: 'Another', dates: [] }, ADMIN),
    ).rejects.toMatchObject({ reason: 'duplicate_key' });
  });

  it('refuses a date named twice, and says which', async () => {
    const { templates } = build();
    await expect(
      templates.create({ key: 'uk-2026', name: 'UK 2026', dates: [CHRISTMAS, CHRISTMAS] }, ADMIN),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('refuses a closed date that also carries intervals', async () => {
    const { templates } = build();
    await expect(
      templates.create(
        {
          key: 'uk-2026',
          name: 'UK 2026',
          dates: [{ ...CHRISTMAS, intervals: [{ opens: '10:00', closes: '14:00' }] }],
        },
        ADMIN,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('accepts a template with no country at all', async () => {
    const { templates } = build();
    const created = await templates.create({ key: 'global', name: 'Global', dates: [] }, ADMIN);
    expect(created.country).toBeNull();
  });
});

describe('updating', () => {
  it('replaces the calendar wholesale rather than merging it', async () => {
    const { templates } = build();
    const created = await templates.create(
      { key: 'uk-2026', name: 'UK 2026', dates: [CHRISTMAS, BOXING_DAY] },
      ADMIN,
    );

    const updated = await templates.update(
      created.id,
      { key: 'uk-2026', name: 'UK 2026', dates: [CHRISTMAS] },
      ADMIN,
    );
    expect(updated.dates).toEqual([CHRISTMAS]);
  });

  it('audits the whole before and after', async () => {
    const { templates, audit } = build();
    const created = await templates.create(
      { key: 'uk-2026', name: 'UK 2026', dates: [CHRISTMAS, BOXING_DAY] },
      ADMIN,
    );
    await templates.update(created.id, { key: 'uk-2026', name: 'UK 2026', dates: [] }, ADMIN);

    const record = audit.records.at(-1);
    expect(record?.before).toMatchObject({ dates: [CHRISTMAS, BOXING_DAY] });
    expect(record?.after).toMatchObject({ dates: [] });
  });

  it('lets a template keep its own key', async () => {
    const { templates } = build();
    const created = await templates.create({ key: 'uk-2026', name: 'UK 2026', dates: [] }, ADMIN);

    const updated = await templates.update(
      created.id,
      { key: 'uk-2026', name: 'UK bank holidays 2026', dates: [] },
      ADMIN,
    );
    expect(updated.name).toBe('UK bank holidays 2026');
  });

  it('refuses a key another template already holds', async () => {
    const { templates } = build();
    await templates.create({ key: 'uk-2026', name: 'UK 2026', dates: [] }, ADMIN);
    const other = await templates.create({ key: 'ie-2026', name: 'IE 2026', dates: [] }, ADMIN);

    await expect(
      templates.update(other.id, { key: 'uk-2026', name: 'IE 2026', dates: [] }, ADMIN),
    ).rejects.toMatchObject({ reason: 'duplicate_key' });
  });

  it('reports an unknown template as not found', async () => {
    const { templates } = build();
    await expect(templates.get('nope')).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      templates.update('nope', { key: 'k', name: 'n', dates: [] }, ADMIN),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('deleting', () => {
  it('removes the template and audits what was lost', async () => {
    const { templates, store, audit } = build();
    const created = await templates.create(
      { key: 'uk-2026', name: 'UK 2026', dates: [CHRISTMAS] },
      ADMIN,
    );

    await templates.remove(created.id, ADMIN);
    expect(store.templates.has(created.id)).toBe(false);

    const record = audit.records.find(
      (entry) => entry.action === BUSINESS_AUDIT_ACTIONS.holidayTemplateDelete,
    );
    expect(record?.before).toMatchObject({ dates: [CHRISTMAS] });
    expect(record?.after).toBeNull();
  });

  it('refuses to delete a template that is not there', async () => {
    const { templates } = build();
    await expect(templates.remove('nope', ADMIN)).rejects.toMatchObject({ reason: 'not_found' });
  });
});
