import 'server-only';

/**
 * The Global Settings console's reads (`CFG-1`, feature map §38, §40 System).
 *
 * ## One screen, several sections of §40
 *
 * Global Settings, Security, Cron, Maintenance and the registration and OAuth
 * editors under Users are **the same console** pointed at different slices of
 * the same catalogue. Feature map §38's first row is one enormous list —
 * "…maintenance mode, API versions, cron jobs, file uploads, security" — and
 * every item on it is a `config` row with a catalogued schema, a default and a
 * scope. Building five screens that each wrote one prefix would be five places
 * for the audit call to be forgotten.
 *
 * So {@link listConfig} reads the whole catalogue once and {@link groupByPrefix}
 * slices it. A key added to `packages/contracts/src/config-keys.ts` next month
 * appears in the right console with no change here, which is the property that
 * makes a 200-key catalogue maintainable at all.
 *
 * ## `rows` is plural because scope is real
 *
 * A key resolves **brand > plan > region > global**, so one key can hold several
 * rows and the console has to show all of them — an operator who saw only the
 * global value and edited it would be surprised when a region override kept
 * winning. The editor therefore always names the scope it is writing at.
 */

import type { ConfigScopeToken } from '@jeiger/contracts';

import { readApi, type ReadResult } from '@/lib/server/read';

/** One stored row: a value at a scope, and who last wrote it. */
export interface ConfigRow {
  readonly key: string;
  readonly scope: ConfigScopeToken;
  readonly value: unknown;
  /** The administrator who last wrote it; `null` when the row was seeded. */
  readonly updatedBy: string | null;
  readonly updatedAt: string;
}

/** One catalogue entry plus whatever rows exist for it. */
export interface ConfigSetting {
  readonly key: string;
  readonly description: string;
  /** Where the key and its default come from — the PRD or PDD section. */
  readonly source: string;
  /** The deepest scope this key may be set at. */
  readonly scope: 'brand' | 'plan' | 'region' | 'global';
  /** The catalogued default; absent when there is none. */
  readonly default?: unknown;
  /** True when the catalogue declares no default, so somebody must supply one. */
  readonly requiresAdministratorValue: boolean;
  readonly rows: readonly ConfigRow[];
}

/** Every catalogued key, with its rows. */
export async function listConfig(): Promise<ReadResult<ConfigSetting[]>> {
  return readApi<ConfigSetting[]>('/admin/config');
}

/** One key, for the editor. */
export async function getConfig(key: string): Promise<ReadResult<ConfigSetting>> {
  return readApi<ConfigSetting>(`/admin/config/${encodeURIComponent(key)}`);
}

/**
 * The keys under one dotted prefix — `security.`, `cron.`, `auth.registration_`.
 *
 * A prefix rather than a hand-kept list per screen, because the catalogue names
 * its own families: `security.password_min_length` belongs on the Security
 * screen because of what it is called, and a key added tomorrow with the same
 * prefix belongs there too without anybody being told.
 */
export function underPrefix(
  settings: readonly ConfigSetting[],
  prefix: string,
): readonly ConfigSetting[] {
  return settings.filter((setting) => setting.key.startsWith(prefix));
}

/**
 * The catalogue grouped by its first dotted segment, in catalogue order.
 *
 * What the Global Settings screen renders: `rps`, `event`, `costshare`, `auth`,
 * `security`, `privacy`, … A `Map` rather than an object because insertion
 * order is the catalogue's order, which groups related rules together in a way
 * alphabetical never would.
 */
export function groupByPrefix(
  settings: readonly ConfigSetting[],
): ReadonlyMap<string, readonly ConfigSetting[]> {
  const groups = new Map<string, ConfigSetting[]>();

  for (const setting of settings) {
    // `rps.best_of` → `rps`; a key with no dot is its own group rather than
    // being dropped, because a catalogue entry the console cannot show is worse
    // than an untidy heading.
    const prefix = setting.key.split('.')[0] ?? setting.key;
    const existing = groups.get(prefix);
    if (existing === undefined) groups.set(prefix, [setting]);
    else existing.push(setting);
  }

  return groups;
}

/**
 * The value in force at a scope, and whether it is a stored row or the default.
 *
 * The console shows both. "3, from the catalogue default" and "3, set by an
 * administrator on 4 March" are different facts, and only the second is
 * something anybody may have intended.
 */
export function valueAt(
  setting: ConfigSetting,
  scope: ConfigScopeToken,
): { readonly value: unknown; readonly stored: boolean; readonly row?: ConfigRow } {
  const row = setting.rows.find((candidate) => candidate.scope === scope);
  if (row !== undefined) return { value: row.value, stored: true, row };
  return { value: setting.default, stored: false };
}
