/**
 * The names and numbers this module writes into `admin_audit`, into PostGIS and
 * into Redis.
 *
 * In one file for the reason `taxonomy.constants.ts`, `geo.constants.ts` and
 * `profile.constants.ts` give: an audit action typed as a literal at the call
 * site is a string that gets misspelt once and silently splits an audit trail
 * in two.
 */

/**
 * The spatial reference the pin is stored in — WGS 84, the one every consumer
 * device reports and every map tile expects.
 *
 * Declared here rather than imported from `modules/geo`, which has the same
 * number: a constant is not a service interface, and importing one across a
 * module boundary is the first step towards importing the repository beside it.
 * The integration suite asserts that a pin written here reads back through the
 * geo module's own radius query, which is what actually keeps the two honest.
 */
export const GEO_SRID = 4326;

/**
 * How many existing listings the duplicate-detection engine will score against
 * one submission.
 *
 * A ceiling on work, not a product rule, so it is a constant rather than a
 * `config` row — the same argument `THROTTLE_BUCKETS` and Argon2id's parameters
 * make. Two hundred is far more than a trigram-and-radius candidate query
 * returns for a real submission, and it bounds the one case that matters: a
 * business called "The Bar" in a dense city.
 */
export const DUPLICATE_CANDIDATE_LIMIT = 200;

/**
 * How wide the candidate query searches, independent of the scoring threshold.
 *
 * Deliberately much larger than `business.duplicate_thresholds.distanceM`: the
 * query's job is to *not miss* a duplicate, and the scorer's job is to decide.
 * A candidate this radius misses is a duplicate nobody ever sees.
 */
export const DUPLICATE_CANDIDATE_RADIUS_M = 2_000;

/** Bytes of entropy in a submission's email-verification token. */
export const SUBMISSION_TOKEN_BYTES = 32;

/**
 * How many reports one account may file in an hour.
 *
 * Anti-spam on a route anybody authenticated can reach (`BIZ-7`), so it is a
 * reviewed constant beside the throttle buckets rather than a `config` row an
 * operator could loosen to zero effect.
 */
export const REPORTS_PER_USER_PER_HOUR = 20;

/**
 * The dotted verbs this module writes to `admin_audit`.
 *
 * ## Why the business side writes here too (`TASK-033`)
 *
 * The table is named for the console that reads most of it, and until now only
 * *administrators* wrote to it from this module — with one exception nobody
 * designed as one: `POST /businesses/:id/team` grants a role through
 * `RbacService.assign`, which has always recorded the grant with the team
 * manager as its actor. So a business owner's action has been landing in
 * `admin_audit` since P13.
 *
 * The dashboard's activity log makes that deliberate rather than incidental.
 * The alternative — a second append-only table for the same question, with its
 * own trigger and its own retention — would mean "who changed this listing?"
 * has two answers that can disagree, which is the one property an audit log
 * exists to rule out. `AuditService` is reached as a service interface, the
 * table stays `modules/config`'s, and the append-only triggers cover both
 * audiences at once.
 *
 * The read is scoped: `GET /businesses/:id/activity` asks only for the
 * `(entity_type, entity_id)` pairs that belong to one listing.
 */
export const BUSINESS_AUDIT_ACTIONS = {
  listingUpdate: 'business.listing.update',
  categoriesSet: 'business.categories.set',
  attributeSet: 'business.attribute.set',
  attributeRemove: 'business.attribute.remove',
  highlightsSet: 'business.highlights.set',
  venueSet: 'business.venue.set',
  venueTypesSet: 'business.venue_types.set',
  venueLayoutSet: 'business.venue_layout.set',
  venueModeSet: 'business.venue_mode.set',
  serviceAreaWrite: 'business.service_area.write',
  serviceAreaRemove: 'business.service_area.remove',
  closureRequest: 'business.closure.request',
  closureReopenRequest: 'business.closure.reopen_request',
  statusChange: 'business.status.change',
  submissionDecide: 'business.submission.decide',
  reportDecide: 'business.report.decide',
  closureDecide: 'business.closure.decide',
  verificationDecide: 'business.verification.decide',
  holidayTemplateWrite: 'business.holiday_template.write',
  holidayTemplateDelete: 'business.holiday_template.delete',
} as const;

export const BUSINESS_ENTITY_TYPES = {
  business: 'business',
  submission: 'business_submission',
  report: 'business_report',
  closure: 'business_closure',
  verification: 'verification',
  holidayTemplate: 'holiday_template',
} as const;
