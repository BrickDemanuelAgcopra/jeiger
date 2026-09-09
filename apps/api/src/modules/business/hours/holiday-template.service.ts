/**
 * Holiday templates — feature map §7's Super Admin "Hours engine, **holiday
 * templates**".
 *
 * A named calendar a listing adopts with one column. Without it, every business
 * in a market types the same eight dates by hand and gets one of them wrong.
 *
 * **The dates are replaced as a set, never patched.** A template *is* its
 * calendar, and a per-date PATCH would mean an administrator fixing one bank
 * holiday and leaving another they meant to remove — with no diff anywhere
 * saying so. `admin_audit` records the whole before and after for the same
 * reason.
 *
 * **Nothing is seeded.** No document in this repository lists a public holiday,
 * and shipping a national calendar would be inventing a set of dates and then
 * applying them to real businesses' opening hours.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DatedHoursSchema, type DatedHours, type TaxonomyStatus } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { BUSINESS_AUDIT_ACTIONS, BUSINESS_ENTITY_TYPES } from '../business.constants.js';
import { BusinessStore } from '../business.store.js';
import type { HolidayTemplateRow } from '../entities/holiday-template.entity.js';

export class HolidayTemplateRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'duplicate_key' | 'invalid',
    message: string,
  ) {
    super(message);
    this.name = 'HolidayTemplateRejectedError';
  }
}

/** A template and the calendar it carries — how it is read and written. */
export interface HolidayTemplateWithDates {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly country: string | null;
  readonly status: TaxonomyStatus;
  readonly dates: DatedHours[];
}

export interface HolidayTemplateInput {
  readonly key: string;
  readonly name: string;
  readonly country?: string | null;
  readonly status?: TaxonomyStatus;
  readonly dates: readonly DatedHours[];
}

@Injectable()
export class HolidayTemplateService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<HolidayTemplateRow[]> {
    return this.store.listTemplates();
  }

  async get(id: string): Promise<HolidayTemplateWithDates> {
    const row = await this.store.findTemplate(id);
    if (row === undefined) {
      throw new HolidayTemplateRejectedError('not_found', 'No such holiday template.');
    }
    return this.withDates(row);
  }

  async create(input: HolidayTemplateInput, actorId: string): Promise<HolidayTemplateWithDates> {
    const dates = this.parseDates(input.dates);

    if ((await this.store.findTemplateByKey(input.key)) !== undefined) {
      throw new HolidayTemplateRejectedError(
        'duplicate_key',
        `A holiday template with key "${input.key}" already exists.`,
      );
    }

    const created = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.insertTemplate(
        {
          key: input.key,
          name: input.name,
          country: input.country ?? null,
          status: input.status ?? 'active',
        },
        manager,
      );
      await this.store.setTemplateDates(row.id, dates, manager);

      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.holidayTemplateWrite,
          entityType: BUSINESS_ENTITY_TYPES.holidayTemplate,
          entityId: row.id,
          before: null,
          after: { key: row.key, name: row.name, country: row.country, dates },
        },
        manager,
      );

      return row;
    });

    return { ...toTemplate(created), dates };
  }

  /**
   * A whole-row replace, like `/admin/locations`' PUT and for the same reason:
   * a template is read as a whole, and a partial update of a calendar is how a
   * set of dates comes to mean something nobody intended.
   */
  async update(
    id: string,
    input: HolidayTemplateInput,
    actorId: string,
  ): Promise<HolidayTemplateWithDates> {
    const existing = await this.store.findTemplate(id);
    if (existing === undefined) {
      throw new HolidayTemplateRejectedError('not_found', 'No such holiday template.');
    }

    const dates = this.parseDates(input.dates);
    const before = await this.withDates(existing);

    const clash = await this.store.findTemplateByKey(input.key);
    if (clash !== undefined && clash.id !== id) {
      throw new HolidayTemplateRejectedError(
        'duplicate_key',
        `A holiday template with key "${input.key}" already exists.`,
      );
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.updateTemplate(
        id,
        {
          key: input.key,
          name: input.name,
          country: input.country ?? null,
          status: input.status ?? existing.status,
        },
        manager,
      );
      await this.store.setTemplateDates(id, dates, manager);

      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.holidayTemplateWrite,
          entityType: BUSINESS_ENTITY_TYPES.holidayTemplate,
          entityId: id,
          before,
          after: { key: input.key, name: input.name, country: input.country ?? null, dates },
        },
        manager,
      );

      return row;
    });

    if (updated === undefined) {
      throw new HolidayTemplateRejectedError('not_found', 'No such holiday template.');
    }
    return { ...toTemplate(updated), dates };
  }

  /**
   * Delete a template.
   *
   * The listings that adopted it keep working: the foreign key is `ON DELETE
   * SET NULL`, so they fall back to their own special hours and their weekly
   * schedule. That is why `status: 'disabled'` exists as the gentler option —
   * it stops the template being offered without silently removing eight
   * holidays from every listing on it.
   */
  async remove(id: string, actorId: string): Promise<void> {
    const existing = await this.store.findTemplate(id);
    if (existing === undefined) {
      throw new HolidayTemplateRejectedError('not_found', 'No such holiday template.');
    }
    const before = await this.withDates(existing);

    await this.dataSource.transaction(async (manager) => {
      await this.store.deleteTemplate(id, manager);
      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.holidayTemplateDelete,
          entityType: BUSINESS_ENTITY_TYPES.holidayTemplate,
          entityId: id,
          before,
          after: null,
        },
        manager,
      );
    });
  }

  private async withDates(row: HolidayTemplateRow): Promise<HolidayTemplateWithDates> {
    const dates = await this.store.templateDates(row.id);
    return {
      ...toTemplate(row),
      dates: dates.map((date) => ({
        date: date.date,
        closed: date.closed,
        intervals: date.intervals ?? [],
        label: date.label,
      })),
    };
  }

  /**
   * Validate the calendar, and refuse a date named twice.
   *
   * The primary key would refuse the second insert anyway; catching it here
   * turns a driver error into a message that names the date.
   */
  private parseDates(dates: readonly DatedHours[]): DatedHours[] {
    const parsed: DatedHours[] = [];
    const seen = new Set<string>();

    for (const date of dates) {
      const result = DatedHoursSchema.safeParse(date);
      if (!result.success) {
        throw new HolidayTemplateRejectedError('invalid', `"${date.date}" is not a valid entry.`);
      }
      if (seen.has(result.data.date)) {
        throw new HolidayTemplateRejectedError(
          'invalid',
          `${result.data.date} appears twice in this template.`,
        );
      }
      seen.add(result.data.date);
      parsed.push(result.data);
    }

    return parsed;
  }
}

function toTemplate(row: HolidayTemplateRow): Omit<HolidayTemplateWithDates, 'dates'> {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    country: row.country,
    status: row.status,
  };
}
