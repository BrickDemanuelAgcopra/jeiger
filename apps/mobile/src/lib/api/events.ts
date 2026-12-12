/**
 * Events, their participants and their cost share (P56 · `EVT-1`..`EVT-7`,
 * `CS-1`..`CS-3`, `CS-7`, `RSVP-1`; feature map §11, §12, §14).
 *
 * The same endpoints `apps/web`'s Server Actions call, with the same bodies.
 * Every route here was read off the Nest controller that serves it
 * (`modules/event/events.controller.ts`, `event-participants.controller.ts`,
 * `form-rules.controller.ts`, `me-events.controller.ts`,
 * `saved/saved-events.controller.ts`, `modules/costshare/cost-share.controller.ts`,
 * `modules/rsvp/rsvp.controller.ts`) rather than from memory.
 *
 * ## Two rules this module keeps
 *
 * **Every response is parsed, never cast.** `shapes.ts` says why the phone
 * differs from the web here: a Server Component that renders the wrong shape
 * shows a broken page a developer sees, and a phone renders it into a recycled
 * list cell where `undefined.name` is a red screen on somebody's device.
 *
 * **A 404 is an answer.** A cost share on an event with none, an RSVP nobody
 * made, a draft belonging to somebody else — each is `null` here and a missing
 * section on the screen, never an error state. A 403 is *not* folded in: that
 * is `can()` refusing, and `ApiError.denyReason` is what the screen needs to
 * tell "you are not on this event" from "your plan does not include this".
 */

import {
  CostShareSchemeOptionSchema,
  CostShareViewSchema,
  EventDraftSchema,
  EventFormRulesSchema,
  EventInvitationStyleSchema,
  EventPageSchema,
  EventParticipantListSchema,
  EventVenueSetupSchema,
  EventVenueSetupWriteSchema,
  EventOccasionViewSchema,
  EventOccasionWriteSchema,
  EventViewSchema,
  VenueFacilityPaymentSchema,
  VenueHoldOptionsSchema,
  VenueWaitlistViewSchema,
  VenueBookingExtendWriteSchema,
  VenueBookingExtensionListSchema,
  VenueBookingExtensionSchema,
  VenueBookingSchema,
  VenueHoldWriteSchema,
  OrganizerEventSchema,
  RsvpSettingsViewSchema,
  RsvpViewSchema,
  type CostShareScheme,
  type CostShareSchemeOption,
  type CostShareView,
  type EventCalendarList,
  type EventDraft,
  type EventFormRules,
  type EventInvitationStyle,
  type EventPage,
  type EventParticipant,
  type EventType,
  type EventVenueSetup,
  type EventVenueSetupWrite,
  type EventOccasionWrite,
  type EventView,
  type OrganizerEvent,
  type VenueFacilityPayment,
  type VenueHoldOptions,
  type VenueWaitlistView,
  type VenueBooking,
  type VenueBookingExtension,
  type RsvpAnswer,
  type RsvpResponse,
  type RsvpSettingsView,
  type RsvpView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, api, apiVoid, query } from './client';
import { IgnoredSchema, listOf } from './shapes';

const eventPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}`;

/**
 * A read whose "no" is a missing section rather than a failure.
 *
 * Only 404. A 401 is left to the client's own refresh-and-retry, and a 403
 * carries `can()`'s reason, which the screen shows.
 */
async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/* ------------------------------------------------------------------ reads */

/**
 * `GET /events/:eventId` — the organizer view for somebody who may edit, the
 * public one for everybody else. `EventViewSchema` is the union and tries the
 * organizer shape first, because it is the strict superset.
 */
export async function event(eventId: string): Promise<EventView | null> {
  return optional(async () => api({ path: eventPath(eventId) }, EventViewSchema));
}

/**
 * `GET /events/:eventId/invitation-style` — the Meetup's Invitation Style,
 * resolved (TASK-172 · `EVT-15`). Closed for any other kind, while the flag is
 * off, and when the read fails: the screen then looks as it always did.
 */
export async function invitationStyle(eventId: string): Promise<EventInvitationStyle> {
  try {
    return (
      (await optional(async () =>
        api({ path: `${eventPath(eventId)}/invitation-style` }, EventInvitationStyleSchema),
      )) ?? { open: false, custom: false, style: null }
    );
  } catch {
    return { open: false, custom: false, style: null };
  }
}

/** `GET /events/form-rules` — the limits the form states, resolved from `config`. */
export async function formRules(): Promise<EventFormRules | null> {
  return optional(async () => api({ path: '/events/form-rules' }, EventFormRulesSchema.loose()));
}

/**
 * `GET /events/:eventId/venue-setup` — the venue type the event is held as,
 * its answers, and the types the organizer may choose (TASK-240, `EVT-21`).
 * `null` when the route or the event is not there.
 */
export async function venueSetup(eventId: string): Promise<EventVenueSetup | null> {
  return optional(async () =>
    api({ path: `${eventPath(eventId)}/venue-setup` }, EventVenueSetupSchema.loose()),
  );
}

/**
 * `PUT /events/:eventId/venue-setup` — set (or, with `venueTypeId: null`,
 * clear) the venue type and its answers. The body is parsed before it is sent,
 * so a shape the API would refuse is a rejected promise here; a refused answer
 * comes back as a 400 whose field errors name `details.<key>` (`fieldErrorsOf`).
 */
export async function setVenueSetup(
  eventId: string,
  input: EventVenueSetupWrite,
): Promise<EventVenueSetup> {
  const body = EventVenueSetupWriteSchema.parse(input);
  return api(
    { method: 'PUT', path: `${eventPath(eventId)}/venue-setup`, body },
    EventVenueSetupSchema.loose(),
  );
}

/**
 * TASK-251b (PRD §12 q1479): a party's or a game's details, or `null` for a
 * plain event (or when the route is not there).
 */
export async function occasion(eventId: string): Promise<EventOccasionWrite | null> {
  const view = await optional(async () =>
    api({ path: `${eventPath(eventId)}/occasion` }, EventOccasionViewSchema),
  );
  return view?.occasion ?? null;
}

/**
 * `PUT /events/:eventId/occasion`. Parsed before it is sent, so a shape the API
 * would refuse is a rejected promise here with the schema's own paths.
 */
export async function setOccasion(eventId: string, input: EventOccasionWrite): Promise<void> {
  const body = EventOccasionWriteSchema.parse(input);
  await api(
    { method: 'PUT', path: `${eventPath(eventId)}/occasion`, body },
    EventOccasionViewSchema,
  );
}

/**
 * TASK-241c (`EVT-22`): may this event hold its venue's courts now, which are
 * free for its slot, and the hold it has. `null` for anybody but the organizer.
 */
export async function venueHold(eventId: string): Promise<VenueHoldOptions | null> {
  return optional(async () =>
    api({ path: `${eventPath(eventId)}/venue-hold` }, VenueHoldOptionsSchema),
  );
}

/**
 * Hold the courts for the hold window (the venue's first free ones when none
 * are named). A refusal is a 409 whose `details.reason` is a `VenueHoldRefusal`.
 */
export async function holdVenue(
  eventId: string,
  unitIds?: readonly string[],
  desk: { readonly acceptRules?: boolean; readonly promoCode?: string } = {},
): Promise<VenueHoldOptions> {
  // TASK-290: the court rules agreed to and a promo code ride with the hold (TASK-286/287).
  const promoCode = desk.promoCode?.trim() ?? '';
  const body = VenueHoldWriteSchema.parse({
    ...(unitIds === undefined || unitIds.length === 0 ? {} : { unitIds: [...unitIds] }),
    ...(desk.acceptRules === true ? { acceptRules: true } : {}),
    ...(promoCode.length === 0 ? {} : { promoCode }),
  });
  return api(
    { method: 'POST', path: `${eventPath(eventId)}/venue-hold`, body },
    VenueHoldOptionsSchema,
  );
}

/** Give the hold back. */
export async function releaseVenueHold(eventId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `${eventPath(eventId)}/venue-hold` });
}

/**
 * TASK-243n (`RST-6`): the event's place in the venue's lane waitlist, and
 * whether it may join. `null` for anybody but the organizer.
 */
export async function venueWaitlist(eventId: string): Promise<VenueWaitlistView | null> {
  return optional(async () =>
    api({ path: `${eventPath(eventId)}/venue-waitlist` }, VenueWaitlistViewSchema),
  );
}

/**
 * TASK-243r (`RST-6`): the venue booking the event produced (`EVT-4`). `null`
 * when it has none, or for anybody but the organizer.
 */
export async function venueBooking(eventId: string): Promise<VenueBooking | null> {
  return optional(async () =>
    api({ path: `${eventPath(eventId)}/venue-booking` }, VenueBookingSchema),
  );
}

/** TASK-243r: the booking's session extensions, oldest first (none without a booking). */
export async function venueExtensions(
  eventId: string,
): Promise<readonly VenueBookingExtension[] | null> {
  return optional(async () =>
    api(
      { path: `${eventPath(eventId)}/venue-booking/extensions` },
      VenueBookingExtensionListSchema,
    ),
  );
}

/**
 * Extend the booking by `minutes` when the same lanes or courts are free. A
 * refusal is a 409 (403 when off) whose `details.reason` is a
 * `VenueExtensionRefusal`.
 */
export async function extendVenueSession(
  eventId: string,
  minutes: number,
): Promise<VenueBookingExtension> {
  const body = VenueBookingExtendWriteSchema.parse({ minutes });
  return api(
    { method: 'POST', path: `${eventPath(eventId)}/venue-booking/extensions`, body },
    VenueBookingExtensionSchema,
  );
}

/**
 * Join the waitlist, leave it, or claim the lanes it offered. A refusal is a
 * 409 (403 when off) whose `details.reason` names it.
 */
export async function changeVenueWaitlist(
  eventId: string,
  move: 'join' | 'leave' | 'claim',
): Promise<VenueWaitlistView> {
  return api(
    {
      method: move === 'leave' ? 'DELETE' : 'POST',
      path: `${eventPath(eventId)}/venue-waitlist${move === 'claim' ? '/claim' : ''}`,
    },
    VenueWaitlistViewSchema,
  );
}

/**
 * TASK-241d: what the organizer owes the venue for the courts. `null` when
 * nothing is owed (an empty body), or for anybody else. The card itself is
 * taken on the web page (`venuePaymentUrl`): this app carries no Stripe SDK.
 */
export async function venuePayment(eventId: string): Promise<VenueFacilityPayment | null> {
  try {
    return await api({ path: `${eventPath(eventId)}/venue-payment` }, VenueFacilityPaymentSchema);
  } catch {
    return null;
  }
}

/** `GET /events/drafts/:draftId` — a product-card draft of this account's (`HOME-4`). */
export async function eventDraft(draftId: string): Promise<EventDraft | null> {
  return optional(async () =>
    api({ path: `/events/drafts/${encodeURIComponent(draftId)}` }, EventDraftSchema.loose()),
  );
}

/** `GET /events/:eventId/participants` — organizer only, because it carries addresses. */
export async function participants(eventId: string): Promise<readonly EventParticipant[]> {
  return (
    (await optional(async () =>
      api({ path: `${eventPath(eventId)}/participants` }, EventParticipantListSchema),
    )) ?? []
  );
}

/** `GET /events/:eventId/cost-share` — the apportionment read model (`CS-3`). */
export async function costShare(eventId: string): Promise<CostShareView | null> {
  return optional(async () =>
    api({ path: `${eventPath(eventId)}/cost-share` }, CostShareViewSchema.loose()),
  );
}

/**
 * `GET /events/:eventId/cost-share/schemes` — the schemes **this** organizer may
 * choose on **this** event (`CS-1`, `CS-2`).
 *
 * Already filtered by `can()` and by the administrator's catalogue. The form
 * offers exactly this list and never a contracts default: a scheme an operator
 * turned off must stop being offered here the same day it stops being offered
 * on the web.
 */
export async function schemes(eventId: string): Promise<readonly CostShareSchemeOption[]> {
  const page = await optional(async () =>
    api(
      { path: `${eventPath(eventId)}/cost-share/schemes` },
      listOf(CostShareSchemeOptionSchema.loose()),
    ),
  );
  return page?.items ?? [];
}

/** `GET /me/events?list=` — attending, hosting, saved or past (`EVT-7`). */
export async function myEvents(
  list: EventCalendarList,
  options: { readonly offset?: number; readonly limit?: number } = {},
): Promise<EventPage> {
  const page = await optional(async () =>
    api(
      {
        path: `/me/events${query({ list, limit: options.limit ?? 20, offset: options.offset ?? 0 })}`,
      },
      EventPageSchema.loose(),
    ),
  );
  return page ?? { items: [], total: 0 };
}

/** `GET /events/:eventId/rsvp-settings` — `null` when RSVPs are not open. */
export async function rsvpSettings(eventId: string): Promise<RsvpSettingsView | null> {
  return optional(async () =>
    api({ path: `${eventPath(eventId)}/rsvp-settings` }, RsvpSettingsViewSchema.loose()),
  );
}

/** `GET /events/:eventId/rsvp` — the viewer's own answer, or `null`. */
export async function myRsvp(eventId: string): Promise<RsvpView | null> {
  return optional(async () => api({ path: `${eventPath(eventId)}/rsvp` }, RsvpViewSchema.loose()));
}

/* ----------------------------------------------------------------- writes */

/**
 * `POST /events` — the kind and a title, which is enough to make a draft
 * (`EVT-1`, `HOME-4`).
 *
 * The rest of the form needs an event to hang off, because the scheme list is
 * per event and the participants are children of it. So creation is deliberately
 * two fields and the screen moves to the form; this is P52's arrangement, and
 * the reason CLAUDE.md gives for it holds on a phone too.
 */
export async function createEvent(input: {
  readonly type: EventType;
  readonly title: string;
  readonly draftId?: string | undefined;
  readonly venueBusinessId?: string | undefined;
}): Promise<OrganizerEvent> {
  return api(
    {
      method: 'POST',
      path: '/events',
      body: {
        type: input.type,
        title: input.title,
        ...(input.draftId === undefined ? {} : { draftId: input.draftId }),
        ...(input.venueBusinessId === undefined ? {} : { venueBusinessId: input.venueBusinessId }),
      },
    },
    OrganizerEventSchema.loose(),
  );
}

/**
 * `PATCH /events/:eventId` — every section of the form that is a column on the
 * event: details, venue (`EVT-4`), Themes (`EVT-5`), cover.
 *
 * One function rather than five, because the route is one and the difference
 * between them is which keys the caller sends. A key that is absent is
 * unchanged; a key that is `null` is cleared — which is how the venue is
 * removed.
 */
export async function patchEvent(
  eventId: string,
  body: Readonly<Record<string, unknown>>,
): Promise<void> {
  await apiVoid({ method: 'PATCH', path: eventPath(eventId), body });
}

/** `POST /events/:eventId/participants` — a name plus an address or a number (`EVT-6`). */
export async function addParticipant(
  eventId: string,
  input: {
    readonly name: string;
    readonly email?: string | undefined;
    readonly phone?: string | undefined;
  },
): Promise<void> {
  await apiVoid({
    method: 'POST',
    path: `${eventPath(eventId)}/participants`,
    body: {
      name: input.name,
      ...(input.email === undefined || input.email.length === 0 ? {} : { email: input.email }),
      ...(input.phone === undefined || input.phone.length === 0 ? {} : { phone: input.phone }),
    },
  });
}

export async function removeParticipant(eventId: string, participantId: string): Promise<void> {
  await apiVoid({
    method: 'DELETE',
    path: `${eventPath(eventId)}/participants/${encodeURIComponent(participantId)}`,
  });
}

/**
 * `PUT /events/:eventId/cost-share` — the scheme and the terms it takes
 * (`CS-1`, `CS-2`, `CS-3`).
 *
 * The body carries only what the scheme takes: percentages under `CUSTOM`, an
 * override under anything but `RPS_CHALLENGE` (which "hides other cost inputs",
 * and whose route refuses either rather than ignoring them). Nothing here
 * computes a share — `allocateMinor` in contracts is what the *preview* uses,
 * and the server apportions.
 */
export async function setCostShare(
  eventId: string,
  input: {
    readonly eventType: 'meetup' | 'date';
    readonly scheme: CostShareScheme;
    readonly shares?: readonly { readonly party: string; readonly pct: number }[] | undefined;
    readonly estimatedCostOverrideMinor?: number | null | undefined;
    /** TASK-230: what the event costs beyond the venue and the products. */
    readonly otherCostMinor?: number | null | undefined;
  },
): Promise<void> {
  await apiVoid({
    method: 'PUT',
    path: `${eventPath(eventId)}/cost-share`,
    body: {
      eventType: input.eventType,
      scheme: input.scheme,
      ...(input.scheme === 'CUSTOM' ? { shares: input.shares ?? [] } : {}),
      ...(input.estimatedCostOverrideMinor === undefined
        ? {}
        : { estimatedCostOverrideMinor: input.estimatedCostOverrideMinor }),
      ...(input.otherCostMinor === undefined ? {} : { otherCostMinor: input.otherCostMinor }),
    },
  });
}

/** `POST /events/:eventId/publish` — Draft → published (PDD §8.1). */
export async function publishEvent(eventId: string): Promise<void> {
  await apiVoid({ method: 'POST', path: `${eventPath(eventId)}/publish`, body: {} });
}

/**
 * `POST /events/:eventId/participants/send` — Draft → Sent (`CS-4`, `CS-7`).
 *
 * `Idempotency-Key` is required, because this mints single-use links and mails
 * them: a retried request must send one set of invitations, not two. The key is
 * the caller's, minted once for the decision and reused across a retry.
 */
export async function sendInvitations(
  eventId: string,
  eventType: 'meetup' | 'date',
  idempotencyKey: string,
): Promise<void> {
  await apiVoid({
    method: 'POST',
    path: `${eventPath(eventId)}/participants/send`,
    body: { eventType },
    idempotencyKey,
  });
}

/**
 * `PUT` / `DELETE /events/:eventId/rsvp` — Going, Maybe or withdrawn (`RSVP-1`).
 *
 * P100j: Going and Maybe carry the registration answers — the ones asked of
 * this person (`registrationAnswersOf`), which the screen computes.
 */
export async function setRsvp(
  eventId: string,
  answer: RsvpResponse | 'not_going',
  guests = 0,
  answers: readonly RsvpAnswer[] = [],
): Promise<void> {
  if (answer === 'not_going') {
    await apiVoid({ method: 'DELETE', path: `${eventPath(eventId)}/rsvp` });
    return;
  }
  await apiVoid({
    method: 'PUT',
    path: `${eventPath(eventId)}/rsvp`,
    body: { response: answer, guests, answers },
  });
}

/** `PUT` / `DELETE /events/:eventId/save` — feature map §11 "Save event". */
export async function setEventSaved(eventId: string, saved: boolean): Promise<void> {
  await apiVoid({ method: saved ? 'PUT' : 'DELETE', path: `${eventPath(eventId)}/save` });
}

/**
 * `POST /events/:eventId/cancel` — with the reason the API requires (`EVT-6`).
 *
 * The answer is the updated event, which the screen re-reads anyway; parsed as
 * ignored rather than refused, per `shapes.ts`.
 */
export async function cancelEvent(eventId: string, reason: string): Promise<void> {
  await api(
    { method: 'POST', path: `${eventPath(eventId)}/cancel`, body: { reason } },
    IgnoredSchema,
  );
}

/**
 * The structured cost-share refusal (PDD §8.3), as messages keyed by the field
 * the server named — `scheme`, `estimatedCostOverrideMinor`, or one party's row
 * as `shares.<party>`.
 *
 * The same mapping `apps/web`'s `costShareFailure` makes, so a refusal lands on
 * the same control on both surfaces. `null` when the body is not that shape, so
 * the caller falls back to the envelope's own message.
 */
const CostShareRefusalSchema = z.array(
  z.object({
    field: z.string(),
    code: z.string(),
    message: z.string(),
    party: z.string().optional(),
  }),
);

export function costShareFieldErrors(error: unknown): Record<string, string> | null {
  if (!(error instanceof ApiError) || error.status !== 400) return null;
  const parsed = CostShareRefusalSchema.safeParse(error.envelope.details?.['errors']);
  if (!parsed.success) return null;

  const messages: Record<string, string> = {};
  for (const entry of parsed.data) {
    messages[entry.party === undefined ? entry.field : `shares.${entry.party}`] = entry.message;
  }
  return messages;
}
