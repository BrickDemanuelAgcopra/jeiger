/**
 * The names this module writes into `admin_audit` and Redis, in one file for the
 * reason `business.constants.ts` gives: a string typed at the call site is a
 * string misspelt once, and an audit trail split in two.
 */

/**
 * The organizer's own writes are audited, as P42's group writes are: "who moved
 * this event", "who cancelled it and why" and "who added this person" are the
 * questions somebody is later asked, and `admin_audit` is already where the
 * answer lives. Adding a participant is audited without the contact itself —
 * an address in an append-only table is an address nobody can erase.
 */
export const EVENT_AUDIT_ACTIONS = {
  create: 'event.create',
  update: 'event.update',
  publish: 'event.publish',
  // TASK-170 · `EVT-12`: a publish undone because the send it was for was refused.
  publishRevert: 'event.publish_revert',
  cancel: 'event.cancel',
  archive: 'event.archive',
  restore: 'event.restore',
  delete: 'event.delete',
  copy: 'event.copy',
  themesSet: 'event.themes.set',
  hostsSet: 'event.hosts.set',
  participantAdd: 'event.participant.add',
  participantRemove: 'event.participant.remove',
  // P49 · `EVT-8`. Saving an event and connecting a calendar are a person's own
  // bookmarks and are not audited; changing what other people see is.
  recurrenceSet: 'event.recurrence.set',
  recurrenceClear: 'event.recurrence.clear',
  seriesCancel: 'event.series.cancel',
  occurrencesCreate: 'event.series.occurrences_create',
  meetingCreate: 'event.online.meeting_create',
  // P87b · `EVT-10`. Creating, editing and deleting a blueprint are the
  // organizer's own bookkeeping; turning one into an event other people are
  // invited to is the act worth a record — `copy`'s posture exactly.
  templateApply: 'event.template.apply',
  // TASK-171 · `EVT-14`. Who may edit an event is what other people see change.
  cohostInvite: 'event.cohost.invite',
  cohostAccept: 'event.cohost.accept',
  cohostDecline: 'event.cohost.decline',
  cohostRemove: 'event.cohost.remove',
  cohostLeave: 'event.cohost.leave',
  creatorHandover: 'event.creator.handover',
  // TASK-172 · `EVT-15`: how the event looks to everyone it is sent to.
  styleSet: 'event.style.set',
} as const;

export const EVENT_ENTITY_TYPES = {
  event: 'event',
  participant: 'event_participant',
  series: 'event_series',
  // P87b.
  eventTemplate: 'event_template',
} as const;

/** The Redis prefix of the per-organizer daily invite counter. */
export const INVITE_THROTTLE_PREFIX = 'event:invites';

/** One UTC day, the window `event.participant_invites_per_day` is stated in. */
export const INVITE_WINDOW_SECONDS = 86_400;

/**
 * TASK-179 · the Redis prefix of a rendered link-preview PNG. The key carries
 * the event and its cover, so a new cover is a new key and the old one expires.
 */
export const PREVIEW_IMAGE_CACHE_PREFIX = 'event:preview:v1';

/** How long a rendered preview is kept; a crawler re-asks well within it. */
export const PREVIEW_IMAGE_CACHE_SECONDS = 86_400;

/** What a calendar page holds when the caller does not say. */
export const CALENDAR_DEFAULT_LIMIT = 25;

/** P49. How many series one materialiser run takes before it yields to the next job. */
export const SERIES_MATERIALISE_BATCH = 100;

/** P49. How many dates a draft series previews before it is published. */
export const SERIES_PREVIEW_OCCURRENCES = 10;

/** P50. The Redis prefix of the per-account hourly comment counter (`event.comment_rate_per_hour`). */
export const COMMENT_RATE_PREFIX = 'event:comments';

/** P50. One hour, the window `event.comment_rate_per_hour` is stated in. */
export const COMMENT_RATE_WINDOW_SECONDS = 3_600;

/** P50. The most comments one page carries; an engineering ceiling, not a product rule. */
export const COMMENT_PAGE_MAX = 100;

/** P50. The most open reports the organizer's queue returns in one read. */
export const COMMENT_REPORT_QUEUE_MAX = 200;

/** P50. Events one retention pass handles before it enqueues another. */
export const CONTENT_RETENTION_BATCH = 200;
