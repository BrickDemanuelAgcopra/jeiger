/**
 * The names the CMS module writes into shared places (P90 · `CMS-1`): its
 * queue, its job, and the `admin_audit` actions and entity types its console
 * records. One file, so a grep for an audit action finds its only writer.
 */

export const CMS_QUEUE = 'cms' as const;
export const CMS_REVALIDATE_JOB = 'revalidate';

/** The `admin_audit` actions the console writes. */
export const CMS_AUDIT_ACTIONS = {
  create: 'cms.document.create',
  saveDraft: 'cms.document.draft',
  publish: 'cms.document.publish',
  unpublish: 'cms.document.unpublish',
  restore: 'cms.document.restore',
  delete: 'cms.document.delete',
} as const;

export const CMS_AUDIT_ENTITY_TYPE = 'cms_document';

/** Console pages default to this many rows; a page never exceeds `MAX_PAGE_SIZE`. */
export const CMS_DEFAULT_PAGE_SIZE = 50;
