import 'server-only';

/**
 * The Notifications console's reads (`NOT-1`, feature map §32, §40).
 *
 * ## The catalogue is the source of truth and the table is an overlay
 *
 * `NOTIFICATION_TEMPLATES` in `@jeiger/contracts` is the only place a template
 * key exists — a key is code, because something has to fire it. The
 * `notification_templates` table holds the *copy*, per channel and per locale.
 * `GET /admin/notifications/templates` joins them catalogue-first, so a trigger
 * a deploy added but a seed has not reached appears at its default rather than
 * being invisible until somebody notices nothing was sent.
 *
 * `stored: false` is therefore the field this console must not hide: "nobody
 * has written copy for this" and "an administrator disabled it" are different
 * facts, and only the second is a decision.
 *
 * ## Six §40 nodes, one table
 *
 * Templates is the editor. Email, SMS and Push are the same rows filtered to a
 * channel, plus that channel's settings. Triggers is the catalogue itself, with
 * the stored state joined on. Inbox is the `inbox` channel — see the screen for
 * why it shows the operator's own and not somebody else's.
 */

import type { NotificationCategory, NotificationTemplateDefinition } from '@jeiger/contracts';

import type { AdminTemplate } from '@/lib/notification-catalogue';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export type { AdminTemplate, NotificationTemplateDefinition };

/** Every catalogued (key, channel), with whatever rows exist. */
export async function listTemplates(): Promise<ReadResult<AdminTemplate[]>> {
  return readApi<AdminTemplate[]>('/admin/notifications/templates');
}

/** Every stored row for one template, across channels and locales. */
export async function templateRows(key: string): Promise<ReadResult<AdminTemplate[]>> {
  return readApi<AdminTemplate[]>(`/admin/notifications/templates/${encodeURIComponent(key)}`);
}

/** One item of the operator's own inbox. */
export interface InboxItem {
  readonly id: string;
  readonly templateKey: string;
  readonly category: NotificationCategory;
  readonly title: string;
  readonly body: string;
  readonly linkWeb: string | null;
  readonly linkApp: string | null;
  readonly createdAt: string;
  readonly readAt: string | null;
}

export interface InboxPage {
  readonly items: readonly InboxItem[];
  readonly unread: number;
  readonly nextCursor: string | null;
}

/**
 * `GET /me/notifications` — the caller's own inbox.
 *
 * There is no route that reads somebody else's, and this console does not ask
 * for one: an inbox is a per-account mailbox, and a support question about one
 * is answered from the support dossier against that account. What this shows is
 * the **inbox channel working**, which is what an operator checking "did the
 * inbox delivery path survive that deploy" actually needs. PRD §12 records the
 * gap rather than papering over it.
 */
export async function operatorInbox(limit = 20): Promise<ReadResult<InboxPage>> {
  return readApi<InboxPage>(`/me/notifications${queryString({ limit })}`);
}

/*
 * `TRIGGERS`, `categoriesInOrder`, `templatesInCategory` and `byAddress` used
 * to live here. All four are functions over the catalogue in
 * `@jeiger/contracts` — no fetch, no cookie — so they moved to
 * `lib/notification-catalogue.ts` and are re-exported. See
 * `lib/read-failure.ts` for the rule.
 */
export {
  byAddress,
  categoriesInOrder,
  templatesInCategory,
  TRIGGERS,
} from '@/lib/notification-catalogue';
