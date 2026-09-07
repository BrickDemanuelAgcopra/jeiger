/**
 * The per-account activity trail (`AUTH-8`).
 *
 * "Activity/audit trail per user; login/device/location history where lawful."
 * One `record()` called from every security-relevant path in this module, one
 * `page()` behind `/me/activity`, and one Cassandra table
 * (`user_audit_trail`, PDD §5.1).
 *
 * **Recording never fails the thing it records.** A sign-in that succeeded and
 * then threw because Cassandra was unreachable would be a worse outcome than a
 * missing history line, so every write is best-effort and logged. That is the
 * same rule `IdentityNotifications` follows for the emails it sends, and it is
 * why `record()` returns `void` and takes no transaction.
 *
 * **Location is written only under a lawful basis**, and the decision is
 * written either way — see `lawful-basis.ts`. Today the country comes from what
 * the request stated (`RequestContext.country`); P15 owns geo resolution and
 * will fill `region` and `city` from the same place `auth.registration_countries`
 * gets its answer. The columns exist now because adding a column to a Cassandra
 * table with live traffic is a migration nobody enjoys, and because the
 * lawful-basis rule is easier to get right when there is somewhere for the data
 * to go.
 *
 * **Paging uses Cassandra's own page state, not a hand-built cursor.** The
 * table is clustered `(at DESC, event_id ASC)` — a mixed order — so a tuple
 * comparison on `(at, event_id)` is subtle enough to get wrong, and a cursor on
 * `at` alone silently drops rows that share a millisecond across a page
 * boundary. The driver's `pageState` is exact by construction; it is wrapped in
 * the standard opaque cursor so `/me/activity` looks like every other paged
 * endpoint.
 *
 * **No IP address, in any form.** See the migration: `user_sessions` already
 * holds a keyed hash for the one support question that needs one, and repeating
 * it per action would build the location history the lawful-basis flag governs.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  decodeCursor,
  encodeCursor,
  type ActivityAction,
  type ActivityEvent,
  type ActivityLocation,
  type ActivityOutcome,
  type ActivityPage,
  type ClientPlatform,
} from '@jeiger/contracts';
import { z } from 'zod';

import { CassandraService } from '../../../infra/cassandra/cassandra.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { normaliseUserAgent } from '../crypto/request-fingerprint.js';
import type { RequestContext } from '../identity.types.js';
import { locationIsLawful } from './lawful-basis.js';

/** One thing that happened to an account. */
export interface ActivityRecord {
  readonly userId: string;
  readonly action: ActivityAction;
  readonly outcome?: ActivityOutcome;
  readonly context?: RequestContext;
  readonly sessionId?: string | null;
  /** A short, non-identifying note: which provider was linked, which factor. */
  readonly detail?: string | null;
}

/** The cursor payload: the driver's own page state and nothing else. */
const ActivityCursorSchema = z.object({ p: z.string().min(1) }).strict();

/** Rows per page. Bounded by `MAX_PAGE_SIZE` at the controller. */
const DEFAULT_ACTIVITY_PAGE_SIZE = 20;

@Injectable()
export class ActivityTrailService {
  private readonly logger = new Logger(ActivityTrailService.name);

  constructor(
    private readonly cassandra: CassandraService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Write one line. Never throws.
   *
   * `now()` produces the `timeuuid` server-side rather than this process
   * generating one, so two API replicas whose clocks differ still order
   * consistently within a partition — and so the driver's `TimeUuid` never has
   * to leave `infra` (CLAUDE.md: the driver client is not reachable from domain
   * code, and the same argument applies to its value types).
   */
  async record(entry: ActivityRecord): Promise<void> {
    try {
      const country = entry.context?.country ?? null;
      const lawful = await locationIsLawful(this.config, country);

      await this.cassandra.for('core').execute(
        `INSERT INTO user_audit_trail (
           user_id, at, event_id, action, outcome, session_id, platform,
           device_label, lawful_basis, country, region, city, detail
         ) VALUES (?, ?, now(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.userId,
          new Date(),
          entry.action,
          entry.outcome ?? 'success',
          entry.sessionId ?? null,
          entry.context?.platform ?? null,
          normaliseUserAgent(entry.context?.userAgent),
          lawful,
          // The three location columns are written *only* under a basis. A
          // `null` beside `lawful_basis = false` is the record of that.
          lawful ? country : null,
          null,
          null,
          entry.detail ?? null,
        ],
      );
    } catch (error) {
      this.logger.error(
        `could not record ${entry.action} for user ${entry.userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * One page of an account's history, newest first.
   *
   * A single-partition slice: the table is clustered `at DESC`, so Cassandra
   * returns them in order and applies the limit rather than this process.
   */
  async page(
    userId: string,
    limit = DEFAULT_ACTIVITY_PAGE_SIZE,
    cursor?: string,
  ): Promise<ActivityPage> {
    const decoded = decodeCursor(ActivityCursorSchema, cursor);

    const result = await this.cassandra
      .for('core')
      .execute('SELECT * FROM user_audit_trail WHERE user_id = ?', [userId], {
        fetchSize: limit,
        ...(decoded === null ? {} : { pageState: decoded.p }),
      });

    const items = (result.rows ?? []).map((row) => toActivityEvent(row));
    // `pageState` is only meaningful when the driver actually has more; it is
    // present-but-stale otherwise, which is why `hasMore` is decided by the row
    // count against the page size rather than by the state being non-empty.
    const hasMore = items.length === limit && typeof result.pageState === 'string';

    return {
      items,
      nextCursor: hasMore ? encodeCursor({ p: result.pageState }) : null,
      hasMore,
    };
  }

  /**
   * The most recent rows, for the `AUTH-6` export.
   *
   * Bounded by `EXPORT_ACTIVITY_LIMIT` at the call site rather than here,
   * because "how much history belongs in an export" is a property of the export
   * and this method is also what the support console will page through.
   */
  async recent(userId: string, limit: number): Promise<ActivityEvent[]> {
    const rows = await this.cassandra
      .for('core')
      .rows('SELECT * FROM user_audit_trail WHERE user_id = ? LIMIT ?', [userId, limit]);
    return rows.map((row) => toActivityEvent(row));
  }
}

/** A driver row as the wire shape. Unknown values degrade rather than throw. */
function toActivityEvent(row: { get(name: string): unknown }): ActivityEvent {
  const at = row.get('at');
  const lawfulBasis = row.get('lawful_basis') === true;
  const location: ActivityLocation = {
    // The column is `text`; the contract narrows it to an alpha-2 code. The
    // narrowing is enforced on the way *in* — nothing writes this column but
    // `record()`, from a country that has already been validated — so this is
    // the one place it is asserted rather than re-parsed, exactly as
    // `UserStore.toAuthenticatedUser` does for `users.country`.
    country: asString(row.get('country')) as ActivityLocation['country'],
    region: asString(row.get('region')),
    city: asString(row.get('city')),
  };

  return {
    id: String(row.get('event_id')),
    at: (at instanceof Date ? at : new Date(0)).toISOString(),
    action: String(row.get('action')) as ActivityAction,
    outcome: (row.get('outcome') === 'failure' ? 'failure' : 'success') satisfies ActivityOutcome,
    platform: asString(row.get('platform')) as ClientPlatform | null,
    device: asString(row.get('device_label')),
    // A row with no basis has no location at all — not an object of three
    // nulls, which a client would render as an empty "where" panel.
    location: lawfulBasis ? location : null,
    lawfulBasis,
  };
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
