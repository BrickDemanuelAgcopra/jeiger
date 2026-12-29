/**
 * Tracked click-outs (TASK-339 · `MON-6`, PRD §12 q1519).
 *
 * Recording is a count of taps on a listing's booking link. It names nobody,
 * stores no destination and redirects nowhere, so there is nothing here to
 * abuse as an open redirect and nothing to erase with a person.
 */

import { Injectable } from '@nestjs/common';
import {
  clickOutRange,
  type AdminClickOutList,
  type ClickOutList,
  type ClickOutSummary,
  type ClickOutWrite,
} from '@jeiger/contracts';

import { ClickOutStore } from './click-out.store.js';

@Injectable()
export class ClickOutService {
  constructor(private readonly store: ClickOutStore) {}

  /** One click, once per token. */
  record(businessId: string, write: ClickOutWrite): Promise<boolean> {
    return this.store.record(businessId, write);
  }

  /** The last `days` days, for one listing or for the whole platform. */
  async summary(
    businessId: string | null,
    days: number,
    now = new Date(),
  ): Promise<ClickOutSummary> {
    const range = clickOutRange(days, now);
    const [kinds, byDay] = await Promise.all([
      this.store.byKind(businessId, range.start, range.until),
      this.store.byDay(businessId, range.start, range.until),
    ]);
    return {
      from: range.from,
      to: range.to,
      kinds,
      days: byDay,
      total: kinds.reduce((sum, row) => sum + row.clicks, 0),
    };
  }

  /** One listing's newest clicks: which link, from where, when. Nobody is on a row. */
  async list(businessId: string, limit: number): Promise<ClickOutList> {
    const { items, total } = await this.store.page(businessId, limit);
    return {
      items: items.map((row) => ({
        id: row.id,
        kind: row.kind,
        surface: row.surface,
        createdAt: row.createdAt.toISOString(),
      })),
      total,
    };
  }

  /** The same for an administrator: every listing's, or one's, each row naming its listing. */
  async adminList(businessId: string | null, limit: number): Promise<AdminClickOutList> {
    const { items, total } = await this.store.page(businessId, limit);
    return {
      items: items.map((row) => ({
        id: row.id,
        businessId: row.businessId,
        kind: row.kind,
        surface: row.surface,
        createdAt: row.createdAt.toISOString(),
      })),
      total,
    };
  }
}
