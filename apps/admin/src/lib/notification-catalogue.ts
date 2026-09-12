/**
 * The notification catalogue, as the console reads it (`NOT-1`, feature map §32).
 *
 * `NOTIFICATION_TEMPLATES` in `@jeiger/contracts` is the only place a template
 * key exists — a key is code, because something has to fire it — and these are
 * the three questions the screens ask of it. Pure: see `lib/read-failure.ts`
 * for why that means they are not behind `server-only`.
 */

import {
  NOTIFICATION_TEMPLATES,
  templatesInCategory,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationTemplateDefinition,
} from '@jeiger/contracts';

/**
 * One row of `GET /admin/notifications/templates`.
 *
 * Declared here rather than imported: it is a Nest DTO class in `apps/api`, and
 * the fields that are *values* — the channel, the category, the delay and
 * audience rules — are already shared schemas. This composes the envelope, the
 * `lib/server/flags.ts` rule.
 */
export interface AdminTemplate {
  readonly key: string;
  readonly channel: NotificationChannel;
  readonly locale: string;
  readonly category: NotificationCategory;
  /** From the catalogue, not the row. */
  readonly description: string;
  readonly source: string;
  /** Ignores the recipient's category preference. Only the Account family is. */
  readonly transactional: boolean;
  /** Catalogued but not yet written: seeded disabled, with an empty body. */
  readonly placeholder: boolean;
  /** The Handlebars variables the trigger supplies. */
  readonly variables: readonly string[];
  readonly subject: string;
  readonly body: string;
  readonly deepLinkTpl: string | null;
  readonly enabled: boolean;
  readonly sender: string | null;
  readonly delayPolicy: unknown;
  readonly audienceRule: unknown;
  readonly frequencyCap: unknown;
  readonly throttle: unknown;
  readonly version: number;
  /** False when the row has never been created — the copy is a default. */
  readonly stored: boolean;
  readonly updatedBy: string | null;
  readonly updatedAt: string | null;
}

/** Every catalogued trigger. Code, not configuration — something has to fire it. */
export const TRIGGERS: readonly NotificationTemplateDefinition[] = NOTIFICATION_TEMPLATES;

export { templatesInCategory };

/**
 * The catalogue's own families, in catalogue order.
 *
 * Derived rather than restated from `NOTIFICATION_CATEGORIES`, so a family with
 * no triggers yet does not appear as an empty heading and a family added to the
 * catalogue appears without anybody editing a list here.
 */
export function categoriesInOrder(): readonly NotificationCategory[] {
  const seen: NotificationCategory[] = [];
  for (const definition of NOTIFICATION_TEMPLATES) {
    if (!seen.includes(definition.category)) seen.push(definition.category);
  }
  return seen;
}

/**
 * The stored rows keyed by `key:channel:locale`.
 *
 * The list route answers one entry per stored row *plus* a placeholder for each
 * catalogued (key, channel) that has none, so a map keyed on all three is how a
 * screen finds "the English email for this trigger" without scanning.
 */
export function byAddress(rows: readonly AdminTemplate[]): ReadonlyMap<string, AdminTemplate> {
  return new Map(rows.map((row) => [`${row.key}:${row.channel}:${row.locale}`, row]));
}
