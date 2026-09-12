import 'server-only';

/**
 * The Dashboard's tiles (feature map §40 ▸ Dashboard).
 *
 * ## It reports what the platform can actually answer
 *
 * There is no analytics controller yet — `analytics` is TASK-089 — so the
 * honest set of KPIs today is the set something already computes:
 *
 * | Tile | Source |
 * | --- | --- |
 * | Store health | `/health/ready`, the four Terminus indicators |
 * | Feature flags | `/admin/flags`: how many are catalogued, stored, and on |
 * | Configuration | `/admin/config`: how many keys carry an override |
 * | Moderation | `/admin/moderation/queues`: pending per queue |
 * | Recent activity | `/admin/audit`: the last few admin actions |
 *
 * A tile showing "12,480 active users" would be a number nobody computes, and a
 * dashboard that invents one is worse than a dashboard that says where the
 * number will come from. The two tiles TASK-089 will add — platform usage and
 * revenue — are named on the screen as planned rather than mocked.
 *
 * ## Every tile is read independently and may fail alone
 *
 * A Read-only Auditor holds `permission.config.read` and
 * `permission.audit.read` but not `permission.case.read`, so their moderation
 * tile is legitimately refused while the rest of the page is fine. `readApi`
 * answers a reason rather than throwing, and the tile renders it — see
 * `lib/server/read.ts`.
 */

import { readApi, type ReadResult } from '@/lib/server/read';

/** One row of `GET /admin/moderation/queues`. */
export interface ModerationQueue {
  readonly queue: string;
  readonly label: string;
  /** The admin path this queue's board lives at, as the API names it. */
  readonly path: string;
  /** `null` when the queue itself could not answer — not the same as zero. */
  readonly pending: number | null;
  readonly error: string | null;
}

export async function moderationQueues(): Promise<ReadResult<ModerationQueue[]>> {
  const result = await readApi<{ queues: ModerationQueue[] }>('/admin/moderation/queues');
  return result.ok ? { ok: true, data: result.data.queues } : result;
}

/** What the Feature Flags tile counts. */
export interface FlagTotals {
  /** Every key in `packages/contracts/src/flag-keys.ts`. */
  readonly catalogued: number;
  /** Keys with a `feature_flags` row — somebody made a decision about these. */
  readonly stored: number;
  /** Keys in `enabled`, which is the only state that is on for everybody. */
  readonly enabled: number;
  /** Keys in `beta` or `rollout` — on for some people, which is its own answer. */
  readonly partial: number;
}

export function flagTotals(flags: readonly { state: string; stored: boolean }[]): FlagTotals {
  return {
    catalogued: flags.length,
    stored: flags.filter((flag) => flag.stored).length,
    enabled: flags.filter((flag) => flag.state === 'enabled').length,
    partial: flags.filter((flag) => flag.state === 'beta' || flag.state === 'rollout').length,
  };
}

/** What the Configuration tile counts. */
export interface ConfigTotals {
  readonly catalogued: number;
  /** Keys with at least one row at any scope. */
  readonly overridden: number;
  /**
   * Keys the catalogue declares no default for.
   *
   * `CONFIG_KEYS_WITHOUT_DEFAULT` is not a curiosity: until an administrator
   * supplies a value, reading one of these throws. A count above zero with no
   * override is a deployment that will fail the first time somebody reaches the
   * feature, which is worth a number on the front page.
   */
  readonly awaitingValue: number;
}

export function configTotals(
  settings: readonly { requiresAdministratorValue: boolean; rows: readonly unknown[] }[],
): ConfigTotals {
  return {
    catalogued: settings.length,
    overridden: settings.filter((setting) => setting.rows.length > 0).length,
    awaitingValue: settings.filter(
      (setting) => setting.requiresAdministratorValue && setting.rows.length === 0,
    ).length,
  };
}
