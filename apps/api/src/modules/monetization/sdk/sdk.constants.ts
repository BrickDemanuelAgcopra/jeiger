/** SDK licensing's names, keys and bounds (TASK-107c · `MON-4`; ADR-172). */

import type { PermissionKey } from '@jeiger/contracts';

/** The licensee's routes: the developer portal's permission, at its business (q1189). */
export const SDK_LICENSEE_PERMISSION = 'permission.developer.manage' satisfies PermissionKey;
/** The console's pair: licences sit beside API Plans & Metering (q1188). */
export const SDK_ADMIN_READ = 'permission.api.read' satisfies PermissionKey;
export const SDK_ADMIN_WRITE = 'permission.api.manage' satisfies PermissionKey;

export const SDK_QUEUE = 'sdk';
export const SDK_FLUSH_JOB = 'sdk-flush';
export const SDK_ROLLUP_JOB = 'sdk-rollup';
/** TASK-107d: raise, charge and reconcile the licences' bills (`sdk.billing_cron`). */
export const SDK_BILLING_JOB = 'sdk-billing';
export const SDK_FLUSH_SCHEDULER_ID = 'sdk-flush-scheduler';
export const SDK_ROLLUP_SCHEDULER_ID = 'sdk-rollup-scheduler';
export const SDK_BILLING_SCHEDULER_ID = 'sdk-billing-scheduler';

/** Dirty `(day, licence)` pairs copied per flush run. */
export const SDK_METER_FLUSH_BATCH = 500;

/** How long a day's counters outlive the day in Redis — the public API's week and a day. */
export const SDK_METER_RETENTION_SECONDS = 8 * 24 * 60 * 60;

/** How long a "is this licensee partner active" answer is reused. PDD §20: ≤ 60 s. */
export const SDK_LICENSEE_CACHE_SECONDS = 60;

/** `last_used_at` is written at most this often per key. */
export const SDK_KEY_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/** `jsk_` + eight characters: enough to tell two keys apart on a screen. */
export const SDK_KEY_DISPLAY_PREFIX_LENGTH = 'jsk_'.length + 8;

export const SDK_DEFAULT_PAGE = 25;
export const SDK_MAX_PAGE = 100;

export const SDK_AUDIT = {
  create: 'sdk.licence.create',
  update: 'sdk.licence.update',
  transition: 'sdk.licence.transition',
  keyRevoke: 'sdk.key.revoke',
} as const;

export const SDK_AUDIT_ENTITY = {
  licence: 'sdk_licence',
  key: 'sdk_key',
} as const;

export const sdkRedisKeys = {
  meter: (day: string, licenceId: string): string => `sdk:meter:${day}:${licenceId}`,
  meterDirty: (): string => 'sdk:meter:dirty',
  rate: (licenceId: string, minute: number): string => `sdk:rate:${licenceId}:${String(minute)}`,
  licensee: (partnerId: string): string => `sdk:licensee:${partnerId}`,
} as const;

export function sdkDirtyMember(day: string, licenceId: string): string {
  return `${day}|${licenceId}`;
}

export function parseSdkDirtyMember(
  member: string,
): { readonly day: string; readonly licenceId: string } | null {
  const [day, licenceId, extra] = member.split('|');
  if (extra !== undefined || day === undefined || licenceId === undefined) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day) || licenceId.length === 0) return null;
  return { day, licenceId };
}
