import 'server-only';

/**
 * The Audit Logs console's read (`CFG-2`, feature map §38, §40 System).
 *
 * `GET /admin/audit` is keyset-paged on `(at, id)` descending and gated at
 * `permission.audit.read`. There is **no write**, here or at the API:
 * `admin_audit` is append-only by database trigger, and a console able to edit
 * it would be the one thing an audit log must not have.
 *
 * ## The cursor is opaque, and this module keeps it that way
 *
 * `AuditService` encodes `at|id` as base64url. Nothing here decodes it — the
 * console carries whatever the API gave it into the next query string. A viewer
 * that understood the cursor would be a second implementation of the paging
 * rule, and the whole point of keyset paging is that there is only one.
 *
 * ## Filters are the two indexes the table carries
 *
 * `entityType`/`entityId` (`admin_audit_entity_idx`) answers "what happened to
 * this config key?"; `actorId` (`admin_audit_actor_idx`) answers "what did this
 * operator do?". Both are questions an auditor actually asks, and both are
 * index scans rather than a scan over the one table nobody may truncate.
 */

import { AuditPageSchema, type AuditEntry, type AuditPage } from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export interface AuditQuery {
  readonly entityType?: string | undefined;
  /** Only meaningful with `entityType`; the API refuses it alone. */
  readonly entityId?: string | undefined;
  readonly actorId?: string | undefined;
  readonly action?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

/** What the console shows per page. Well under the API's cap of 200. */
export const AUDIT_PAGE_SIZE = 50;

/** One page of the log, newest first. */
export async function auditPage(query: AuditQuery = {}): Promise<ReadResult<AuditPage>> {
  const result = await readApi<unknown>(
    `/admin/audit${queryString({
      entityType: query.entityType,
      // The API refuses an entity id without a type, so sending one alone would
      // turn a mistyped URL into a 422 the operator cannot act on.
      entityId: query.entityType === undefined ? undefined : query.entityId,
      actorId: query.actorId,
      action: query.action,
      cursor: query.cursor,
      limit: query.limit ?? AUDIT_PAGE_SIZE,
    })}`,
  );

  if (!result.ok) return result;

  /*
   * Parsed, not cast. This is the one screen whose whole purpose is to be
   * trustworthy: an entry rendered from a payload nobody checked is an entry
   * nobody should rely on, and a silently-undefined `before` would render as
   * "no change" — the most misleading thing this viewer could say.
   */
  const parsed = AuditPageSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

/**
 * The `entity_type` values this console filters on.
 *
 * Restated from `apps/api`'s module constants — `CONFIG_AUDIT_ENTITY_TYPE`,
 * `FLAG_AUDIT_ENTITY_TYPE` and the rest — because they are Nest module
 * constants this app cannot import, and a filter that sent the wrong string
 * would show an empty log rather than an error. `e2e/config.spec.ts` asserts
 * `config` against a real row, which is the check that keeps this honest.
 *
 * The list is what a console offers as a filter, not what the table may hold:
 * an `entity_type` from a module P31 has not met still renders in an unfiltered
 * page, because the reader knows none of the shapes.
 */
export const AUDIT_ENTITY_TYPES = {
  config: 'config',
  featureFlag: 'feature_flag',
  // P32 · the nine §40 sections. Each value is one module constant:
  // `BUSINESS_ENTITY_TYPES`, `TAXONOMY_ENTITY_TYPES`, `GEO_AUDIT_ENTITY_TYPES`,
  // `PRODUCT_ENTITY_TYPES`, `PROFILE_ENTITY_TYPES`, `MEDIA_AUDIT_ENTITY_TYPE`,
  // `PLAN_AUDIT_ENTITY_TYPE`, `SUBSCRIPTION_AUDIT_ENTITY_TYPE`,
  // `COUPON_AUDIT_ENTITY_TYPE`, `TEMPLATE_AUDIT_ENTITY_TYPE`, and `'case'` and
  // `'review'`, which their services write as literals.
  business: 'business',
  businessSubmission: 'business_submission',
  businessReport: 'business_report',
  businessClosure: 'business_closure',
  verification: 'verification',
  product: 'product',
  category: 'category',
  topic: 'topic',
  attribute: 'attribute',
  attributeGroup: 'attribute_group',
  catalogItem: 'catalog_item',
  categoryEligibility: 'category_feature_eligibility',
  profileField: 'profile_field',
  location: 'location',
  serviceArea: 'service_area',
  media: 'media',
  review: 'review',
  collectionEditorialSlot: 'collection_editorial_slot',
  case: 'case',
  // `USER_AUDIT_ENTITY_TYPE`, `ERASURE_AUDIT_ENTITY_TYPE` and
  // `IMPERSONATION_AUDIT_ENTITY_TYPE` are all `'user'`: an auditor asking "what
  // happened to this account" wants one query, whatever kind of change it was.
  user: 'user',
  plan: 'plan',
  userSubscription: 'user_subscription',
  coupon: 'coupon',
  notificationTemplate: 'notification_template',
} as const;

/** The entity types one §40 section's History screen filters on. */
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[keyof typeof AUDIT_ENTITY_TYPES];

/**
 * The entity id `admin_audit` stores for a config row.
 *
 * `ConfigStore` writes `<key>@<scope>`, so the Global Settings editor can link
 * straight to the history of the exact row it just changed rather than to every
 * change to that key at every scope. Stated here, once, because two spellings
 * of it would mean a "history" link that silently matched nothing.
 */
export function configEntityId(key: string, scope: string): string {
  return `${key}@${scope}`;
}

export type { AuditEntry, AuditPage };
