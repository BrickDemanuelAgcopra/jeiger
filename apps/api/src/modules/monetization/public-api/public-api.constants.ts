/** P91 · `INT-1`, `MON-3` — the public API's names, keys and bounds (ADR-118). */

import type { PermissionKey, PublicApiResource } from '@jeiger/contracts';

import { ownerKey } from './public-api.owner.js';
import type { ApiOwner } from './public-api.types.js';

/** The business-scoped permission every developer-portal route asks. */
export const DEVELOPER_PERMISSION = 'permission.developer.manage' satisfies PermissionKey;

/**
 * P100h · what a network's developer routes ask, at the network: the Network
 * Admin's permission, as every other network write (q922). There is no
 * network-scoped `permission.developer.manage` or `permission.billing.manage`.
 */
export const NETWORK_DEVELOPER_PERMISSION = 'permission.network.manage' satisfies PermissionKey;

/** The header a key may travel in; `Authorization: Bearer` is the other door. */
export const API_KEY_HEADER = 'x-jeiger-api-key';

export const PUBLIC_API_QUEUE = 'public-api';
export const PUBLIC_API_FLUSH_JOB = 'public-api-flush';
export const PUBLIC_API_ROLLUP_JOB = 'public-api-rollup';
export const PUBLIC_API_FLUSH_SCHEDULER_ID = 'public-api-flush-scheduler';
export const PUBLIC_API_ROLLUP_SCHEDULER_ID = 'public-api-rollup-scheduler';
/** P91b · invoicing and detection. */
export const PUBLIC_API_BILLING_JOB = 'public-api-billing';
export const PUBLIC_API_ABUSE_SCAN_JOB = 'public-api-abuse-scan';
export const PUBLIC_API_BILLING_SCHEDULER_ID = 'public-api-billing-scheduler';
export const PUBLIC_API_ABUSE_SCAN_SCHEDULER_ID = 'public-api-abuse-scan-scheduler';

/** Dirty `(day, application)` pairs copied per flush run. */
export const METER_FLUSH_BATCH = 500;

/**
 * How long a day's counters outlive the day in Redis — long enough for a
 * worker outage of a week to lose nothing, short enough that Redis never holds
 * a month of history. PostgreSQL is where usage is kept.
 */
export const METER_RETENTION_SECONDS = 8 * 24 * 60 * 60;

/** How long an "is this owner allowed the public API" answer is reused. PDD §20: ≤ 60 s. */
export const ACCESS_CACHE_SECONDS = 60;

/** `last_used_at` is written at most this often per key — a hot key is not a write per call. */
export const KEY_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export const DEFAULT_PUBLIC_PAGE_SIZE = 25;

export const AUDIT_ENTITY = {
  plan: 'api_plan',
  application: 'api_application',
  key: 'api_key',
  client: 'api_oauth_client',
} as const;

export const AUDIT_ACTION = {
  planCreate: 'api.plan.create',
  planUpdate: 'api.plan.update',
  planStatus: 'api.plan.status',
  applicationSuspend: 'api.application.suspend',
  applicationReinstate: 'api.application.reinstate',
  keyRevoke: 'api.key.revoke',
  clientRevoke: 'api.client.revoke',
} as const;

export const redisKeys = {
  meter: (day: string, applicationId: string): string => `api:meter:${day}:${applicationId}`,
  meterDirty: (): string => 'api:meter:dirty',
  rate: (applicationId: string, minute: number): string =>
    `api:rate:${applicationId}:${String(minute)}`,
  token: (hash: string): string => `api:oauth:${hash}`,
  access: (owner: ApiOwner): string => `api:access:${ownerKey(owner)}`,
} as const;

export function dirtyMember(day: string, applicationId: string): string {
  return `${day}|${applicationId}`;
}

export function parseDirtyMember(
  member: string,
): { readonly day: string; readonly applicationId: string } | null {
  const [day, applicationId, extra] = member.split('|');
  if (extra !== undefined || day === undefined || applicationId === undefined) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day) || applicationId.length === 0) return null;
  return { day, applicationId };
}

/** Which resource a metered hash field names — anything else in a hash is ignored. */
export function isMeteredResource(value: string): value is PublicApiResource {
  return value === 'places' || value === 'events' || value === 'products' || value === 'leads';
}
