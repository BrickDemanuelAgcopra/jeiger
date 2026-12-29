/**
 * Tracked click-outs (TASK-339 · `MON-6`, PRD §12 q1519).
 *
 * Recording is a count of taps on a listing's booking link. It names nobody,
 * stores no destination and redirects nowhere, so there is nothing here to
 * abuse as an open redirect and nothing to erase with a person.
 */

import { Injectable } from '@nestjs/common';
import { clickOutRange, type ClickOutSummary, type ClickOutWrite } from '@jeiger/contracts';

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
}
