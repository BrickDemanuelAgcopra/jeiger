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
  cancel: 'event.cancel',
  archive: 'event.archive',
  restore: 'event.restore',
  delete: 'event.delete',
  copy: 'event.copy',
  themesSet: 'event.themes.set',
  hostsSet: 'event.hosts.set',
  participantAdd: 'event.participant.add',
  participantRemove: 'event.participant.remove',
} as const;

export const EVENT_ENTITY_TYPES = {
  event: 'event',
  participant: 'event_participant',
} as const;

/** The Redis prefix of the per-organizer daily invite counter. */
export const INVITE_THROTTLE_PREFIX = 'event:invites';

/** One UTC day, the window `event.participant_invites_per_day` is stated in. */
export const INVITE_WINDOW_SECONDS = 86_400;

/** What a calendar page holds when the caller does not say. */
export const CALENDAR_DEFAULT_LIMIT = 25;
