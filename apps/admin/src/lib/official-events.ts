/**
 * Events ▸ Community/Elite's official-events console — its pure half (P88f ·
 * `SOC-4`, feature map §19 "Staff permissions, events CMS", §40; ADR-114).
 *
 * No `server-only` here: the page, the actions and a unit test all read it, and
 * a test that could not import the table the screen draws from would be testing
 * a copy of it.
 *
 * ## A control is drawn only where the service would accept it
 *
 * {@link officialEventActions} restates `EventService`'s own guards, and it
 * restates them from the same data — `EVENT_STATUS_TRANSITIONS` — rather than
 * from a list written here:
 *
 * | control | the service's guard |
 * | --- | --- |
 * | Publish | `assertTransition(status, 'published')` from `draft` (from `archived` it is *restore*) |
 * | Cancel | `assertTransition(status, 'cancelled')` from `published` (from `archived` it is *restore*); the cut-off before the start is the API's to refuse, with its own sentence |
 * | Archive | `assertTransition(status, 'archived')`, and a published event only once it has **ended** (`hasEnded`) |
 * | Restore | `archived` only |
 * | Delete | `draft` only — a published event is cancelled instead |
 * | Edit | `draft` or `published` |
 *
 * `now` is a parameter, so "has it ended" is the server's instant, not a
 * browser's.
 *
 * ## What the form does not have
 *
 * No price, no venue, no group, no kind and no recurrence. The first three are
 * `OfficialEventRules`' refusals (PRD §12 q701, q702) and the staff DTOs 400
 * them; the kind is the route's; and ADR-114's Consequences offers no series
 * for an official event. A field a form does not have is a refusal nobody can
 * provoke.
 */

import {
  EVENT_FORMATS,
  canTransitionEventStatus,
  zonedLocalToIso,
  type EventFormat,
  type EventStatus,
  type FieldError,
} from '@jeiger/contracts';

/** The permission every write on this console asks (`permission.community.manage`). */
export const OFFICIAL_EVENTS_MANAGE = 'permission.community.manage' as const;

/** Where the console lives, and where one official event is edited. */
export const OFFICIAL_EVENTS_PATH = '/events/community-elite';

export function officialEventPath(eventId: string): string {
  return `${OFFICIAL_EVENTS_PATH}/${eventId}`;
}

export const OFFICIAL_EVENT_TRANSITIONS = [
  'publish',
  'cancel',
  'archive',
  'restore',
  'delete',
] as const;
export type OfficialEventTransition = (typeof OFFICIAL_EVENT_TRANSITIONS)[number];

export interface OfficialEventFacts {
  readonly status: EventStatus;
  readonly startsAt: string | null;
  readonly durationMin: number | null;
}

/** `EventService`'s `hasEnded`, over the wire shape. */
export function officialEventHasEnded(event: OfficialEventFacts, now: Date): boolean {
  if (event.startsAt === null) return false;
  const end = Date.parse(event.startsAt) + (event.durationMin ?? 0) * 60_000;
  return end < now.getTime();
}

/** The transitions the service would accept for this event now — see the header. */
export function officialEventActions(
  event: OfficialEventFacts,
  now: Date,
): readonly OfficialEventTransition[] {
  const { status } = event;
  const actions: OfficialEventTransition[] = [];
  if (status === 'draft' && canTransitionEventStatus(status, 'published')) actions.push('publish');
  if (status === 'published' && canTransitionEventStatus(status, 'cancelled')) {
    actions.push('cancel');
  }
  if (
    canTransitionEventStatus(status, 'archived') &&
    (status === 'cancelled' || officialEventHasEnded(event, now))
  ) {
    actions.push('archive');
  }
  if (status === 'archived') actions.push('restore');
  if (status === 'draft') actions.push('delete');
  return actions;
}

/** `EventService.update`'s own guard. */
export function officialEventEditable(status: EventStatus): boolean {
  return status === 'draft' || status === 'published';
}

/**
 * What a decision did, for the URL it comes back on. A decision that changes
 * what the page renders redirects (P52), and the page reads this back against
 * the closed list — never echoed raw.
 */
export const OFFICIAL_EVENT_OUTCOMES = [
  'created',
  'saved',
  'published',
  'cancelled',
  'archived',
  'restored',
  'deleted',
] as const;
export type OfficialEventOutcome = (typeof OFFICIAL_EVENT_OUTCOMES)[number];

export const OFFICIAL_EVENT_OUTCOME_OF: Readonly<
  Record<OfficialEventTransition, OfficialEventOutcome>
> = {
  publish: 'published',
  cancel: 'cancelled',
  archive: 'archived',
  restore: 'restored',
  delete: 'deleted',
};

export function toOfficialEventOutcome(value: unknown): OfficialEventOutcome | undefined {
  return OFFICIAL_EVENT_OUTCOMES.find((outcome) => outcome === value);
}

/*
 * ------------------------------------------------------------------ the form
 */

/** The form's control names — one list, so the form and the reader cannot disagree. */
export const OFFICIAL_EVENT_FIELDS = {
  title: 'title',
  description: 'description',
  date: 'date',
  time: 'time',
  timezone: 'timezone',
  durationMin: 'durationMin',
  format: 'format',
  locationId: 'locationId',
  address: 'address',
  directions: 'directions',
  onlineUrl: 'onlineUrl',
  onlineInstructions: 'onlineInstructions',
} as const;

/** The body `POST /admin/community/events` and its `PATCH` take — never a price, venue or group. */
export interface OfficialEventBody {
  title?: string;
  description?: string | null;
  startsAt?: string;
  timezone?: string;
  durationMin?: number;
  format?: EventFormat;
  locationId?: string | null;
  address?: string | null;
  directions?: string | null;
  onlineUrl?: string | null;
  onlineInstructions?: string | null;
}

export type OfficialEventBodyResult =
  | { readonly ok: true; readonly body: OfficialEventBody }
  | { readonly ok: false; readonly fieldErrors: readonly FieldError[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * The form, read into the API's body.
 *
 * An **empty control is no answer**: on a create it is left out, and on an
 * edit a nullable field is sent as `null` (the operator cleared it) while a
 * field the API cannot clear (`title`, the start) is left out. The date, time
 * and zone are one question — a wall clock means nothing without its zone —
 * so they are asked together and converted with the contracts' own
 * `zonedLocalToIso`, never a second date implementation.
 */
export function officialEventBodyOf(
  form: FormData,
  mode: 'create' | 'update',
): OfficialEventBodyResult {
  const F = OFFICIAL_EVENT_FIELDS;
  const errors: FieldError[] = [];
  const body: OfficialEventBody = {};
  const cleared = mode === 'update' ? null : undefined;

  const title = text(form, F.title);
  if (title !== undefined) body.title = title;
  else if (mode === 'create') {
    errors.push({ path: F.title, code: 'required', message: 'An official event needs a title.' });
  }

  for (const name of [
    F.description,
    F.address,
    F.directions,
    F.onlineUrl,
    F.onlineInstructions,
  ] as const) {
    const value = text(form, name);
    if (value !== undefined) body[name] = value;
    else if (cleared !== undefined) body[name] = cleared;
  }

  const locationId = text(form, F.locationId);
  if (locationId === undefined) {
    if (cleared !== undefined) body.locationId = cleared;
  } else if (UUID.test(locationId)) {
    body.locationId = locationId;
  } else {
    errors.push({ path: F.locationId, code: 'invalid', message: 'Choose a city from the list.' });
  }

  const format = text(form, F.format);
  if (format !== undefined) {
    const known = EVENT_FORMATS.find((value) => value === format);
    if (known === undefined) {
      errors.push({ path: F.format, code: 'invalid', message: 'Choose a format from the list.' });
    } else {
      body.format = known;
    }
  }

  const duration = text(form, F.durationMin);
  if (duration !== undefined) {
    const minutes = Number(duration);
    if (Number.isInteger(minutes) && minutes >= 1 && minutes <= 525_600) {
      body.durationMin = minutes;
    } else {
      errors.push({
        path: F.durationMin,
        code: 'invalid',
        message: 'A length is a whole number of minutes, at least one.',
      });
    }
  }

  const date = text(form, F.date);
  const time = text(form, F.time);
  const timezone = text(form, F.timezone);
  if (date !== undefined || time !== undefined) {
    if (date === undefined || time === undefined || timezone === undefined) {
      errors.push({
        path: F.date,
        code: 'incomplete',
        message: 'A start needs a date, a time and the time zone they are in.',
      });
    } else {
      const startsAt = zonedLocalToIso({ date, time }, timezone);
      if (startsAt === undefined) {
        errors.push({
          path: F.timezone,
          code: 'invalid',
          message: 'That is not a date, time and IANA time zone (for example Europe/London).',
        });
      } else {
        body.startsAt = startsAt;
        body.timezone = timezone;
      }
    }
  } else if (timezone !== undefined) {
    body.timezone = timezone;
  }

  return errors.length === 0 ? { ok: true, body } : { ok: false, fieldErrors: errors };
}
