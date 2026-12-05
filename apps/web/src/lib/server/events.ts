import 'server-only';

/**
 * Events, their negotiation and everything hanging off them, as the consumer
 * pages read them (P52 · `EVT-1`..`EVT-9`, `CS-1`..`CS-3`, `CS-7`; feature map
 * §11 and §12, Consumer column).
 *
 * ## The same three rules as `groups.ts`
 *
 * - **A token goes with every read when there is one.** `GET /events/:id` is
 *   `@Public()`, and the API still decides by who is asking: the organizer view
 *   (with `state` and the stored online fields) is only sent to somebody who may
 *   edit, and the online link only to somebody `EventOnlineAccess` admits. An
 *   expired token is retried once as a visitor, so a public page never becomes
 *   an error page because a cookie aged.
 * - **Parsed, never cast** — every body goes through a contracts schema
 *   (`event-wire.ts`, `cost-share.ts`, `rsvp.ts`, `event-comments.ts`).
 * - **404 is an answer.** An event this viewer may not see, a cost share they
 *   are not part of, an RSVP they never made: each is `null`, and the page
 *   decides between `notFound()` and leaving a section out.
 */

import { cache } from 'react';
import { z } from 'zod';
import {
  AttendanceHistorySchema,
  AttendanceListSchema,
  CalendarFeedStatusSchema,
  CostShareSchemeOptionSchema,
  CostShareViewSchema,
  EventCommentSchema,
  EventDraftSchema,
  EventFormRulesSchema,
  EventWaitlistEntryViewSchema,
  EventWaitlistLineSchema,
  EventPageSchema,
  EventVenueSetupSchema,
  EventOccasionViewSchema,
  EventVisibilityViewSchema,
  GameResultListSchema,
  DatePollViewSchema,
  type DatePollView,
  type GameResultList,
  type EventVisibility,
  VenueHoldOptionsSchema,
  VenueFacilityPaymentSchema,
  VenueQuoteSchema,
  VenueRainCheckSchema,
  VenueLeagueViewSchema,
  VenueWaitlistViewSchema,
  VenueBookingExtensionListSchema,
  EventParticipantListSchema,
  EventViewSchema,
  IntegrationConnectionSchema,
  CohostInvitationListSchema,
  EventInvitationStyleSchema,
  InvitationTemplateListSchema,
  EventCohostListSchema,
  InviteeSuggestionListSchema,
  ProductSchema,
  ProductViewFieldsSchema,
  RegistrationFormRulesViewSchema,
  RsvpSettingsViewSchema,
  RsvpViewSchema,
  rpsPaymentViewSchema,
  type RpsPaymentView,
  VenueBookingSchema,
  type AttendanceHistory,
  type AttendanceList,
  type CalendarFeedStatus,
  type CostShareSchemeOption,
  type CostShareView,
  type EventCalendarList,
  type EventComment,
  type EventDraft,
  type EventFormRules,
  type EventWaitlistEntryView,
  type EventWaitlistLine,
  type EventPage,
  type EventParticipant,
  type EventView,
  type EventVenueSetup,
  type EventOccasionWrite,
  type VenueHoldOptions,
  type VenueFacilityPayment,
  type VenueQuote,
  type VenueRainCheck,
  type VenueLeagueView,
  type VenueWaitlistView,
  type VenueBookingExtension,
  type IntegrationConnection,
  type RegistrationFormRulesView,
  type RsvpSettingsView,
  type RsvpView,
  type VenueBooking,
  type CohostInvitationList,
  type EventInvitationStyle,
  type InvitationTemplateList,
  type EventCohostList,
  type InviteeSuggestionList,
} from '@jeiger/contracts';

import { ApiError, apiFetch, type ForwardedHeaders } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';
import { guestPassFor } from '@/lib/server/meetup-guests';

/** How many events one page of My events holds. */
export const MY_EVENTS_PAGE_SIZE = 20;

/** How many comments the event page shows at once. */
export const COMMENT_PAGE_SIZE = 50;

/**
 * A product as a Theme renders it. `ProductResponse` carries `moderationNote`
 * beside the contract's fields; it is always `null` on the public read and the
 * page has no use for it. Since TASK-181 (q1292) the read also carries the
 * people counts and, signed in, the viewer's own state — named here, so the
 * parse stays strict about everything else and an event page keeps its Theme.
 */
export const ThemeProductSchema = ProductSchema.extend({
  moderationNote: z.string().nullable().optional(),
  ...ProductViewFieldsSchema.partial().shape,
});
export type ThemeProduct = z.infer<typeof ThemeProductSchema>;

const SchemeListSchema = z.object({ items: z.array(CostShareSchemeOptionSchema) }).strict();
const CommentPageSchema = z
  .object({ items: z.array(EventCommentSchema), total: z.int().min(0) })
  .strict();
const IntegrationListSchema = z.array(IntegrationConnectionSchema);

/**
 * One read, as this viewer if they have a session and as a visitor if that
 * session has expired. `null` for a 404; any other non-2xx throws to the page's
 * error boundary.
 */
async function read<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { readonly visitorRetry?: boolean; readonly guestPass?: string | undefined } = {},
): Promise<T | null> {
  const token = await accessToken();
  const forward = await forwardedFromHeaders();

  const attempt = async (withToken: string | undefined): Promise<T> => {
    const payload = await apiFetch<unknown>({
      path,
      accessToken: withToken,
      forward,
      ...(options.guestPass === undefined ? {} : { guestPass: options.guestPass }),
    });
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`The API answered ${path} with a shape this app does not recognise.`);
    }
    return parsed.data;
  };

  try {
    return await attempt(token);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404) return null;
    if (error.status === 401 && token !== undefined && options.visitorRetry !== false) {
      try {
        return await attempt(undefined);
      } catch (retry) {
        if (retry instanceof ApiError && retry.status === 404) return null;
        throw retry;
      }
    }
    throw error;
  }
}

/**
 * A read that only means something for a signed-in viewer. `null` for a
 * visitor, a 404, a 403 and a session the API no longer accepts — each is
 * "this section is not for you", never an error page.
 */
async function readSignedIn<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const payload = await apiFetch<unknown>({
      path,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`The API answered ${path} with a shape this app does not recognise.`);
    }
    return parsed.data;
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

const eventPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}`;

/** The event, as this viewer may see it: the organizer view for an editor. Cached per request. */
export const eventView = cache(async (eventId: string): Promise<EventView | null> =>
  // TASK-173 · q1276: a Meetup visitor who answered sees the address.
  read(eventPath(eventId), EventViewSchema, { guestPass: await guestPassFor() }),
);

/**
 * TASK-170 · `EVT-13`: the event as a **signed-out visitor** sees it — what a
 * link preview may say (PRD §12 q1267). No session is read or sent, so a
 * private event is `null` here whoever is asking. Never throws: a preview that
 * cannot be read is the site's default card, never an error page.
 */
export async function publicEventView(
  eventId: string,
  forward?: ForwardedHeaders,
): Promise<EventView | null> {
  try {
    const payload = await apiFetch<unknown>({
      path: eventPath(eventId),
      forward: forward ?? (await forwardedFromHeaders()),
    });
    const parsed = EventViewSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A product-card draft of this account's (`HOME-4`). Anybody else's is a 404, so `null`. */
export async function eventDraft(draftId: string): Promise<EventDraft | null> {
  return readSignedIn(`/events/drafts/${encodeURIComponent(draftId)}`, EventDraftSchema);
}

/** The limits the form states (`GET /events/form-rules`). */
export const eventFormRules = cache(async (): Promise<EventFormRules | null> =>
  readSignedIn('/events/form-rules', EventFormRulesSchema),
);

/** The participant list — organizer only, because it carries addresses. */
export async function eventParticipants(eventId: string): Promise<readonly EventParticipant[]> {
  return (
    (await readSignedIn(`${eventPath(eventId)}/participants`, EventParticipantListSchema)) ?? []
  );
}

/**
 * TASK-170 · `EVT-11`: the JEIGER people the organizer may invite by account
 * (PRD §12 q1266). Closed (`open: false`) while `event_invitee_picker` is off,
 * on a Date Event, and for anybody who may not change the event.
 */
export async function inviteeSuggestions(eventId: string): Promise<InviteeSuggestionList> {
  return (
    (await readSignedIn(
      `${eventPath(eventId)}/invitee-suggestions`,
      InviteeSuggestionListSchema,
    )) ?? { open: false, items: [] }
  );
}

/**
 * Who co-hosts this Meetup (TASK-171 · `EVT-14`), for an editor. Closed while
 * `meetup_cohosts` is off, on any other kind, and for anybody who may not
 * change the event.
 */
export async function eventCohosts(eventId: string): Promise<EventCohostList> {
  return (
    (await readSignedIn(`${eventPath(eventId)}/cohosts`, EventCohostListSchema)) ?? {
      open: false,
      manage: false,
      max: 1,
      items: [],
    }
  );
}

/** The caller's unanswered invitations to co-host (TASK-171). Empty when signed out. */
export const myCohostInvitations = cache(
  async (): Promise<CohostInvitationList> =>
    (await readSignedIn('/me/cohost-invitations', CohostInvitationListSchema)) ?? { items: [] },
);

/** TASK-172 · `EVT-15`: closed — the site's own look. */
const NO_STYLE: EventInvitationStyle = { open: false, custom: false, style: null };

/**
 * How this event looks — its Invitation Style, resolved, for whoever may see
 * it (signed in or not). Closed while `invitation_style` is off and for any
 * kind but a Meetup.
 */
export const eventInvitationStyle = cache(
  async (eventId: string): Promise<EventInvitationStyle> =>
    (await read(`${eventPath(eventId)}/invitation-style`, EventInvitationStyleSchema)) ?? NO_STYLE,
);

/** The Invitation Style library (TASK-172). Empty while the flag is off or signed out. */
export async function invitationStyleTemplates(): Promise<InvitationTemplateList> {
  return (
    (await readSignedIn('/invitation-style-templates', InvitationTemplateListSchema)) ?? {
      items: [],
    }
  );
}

/**
 * The apportionment table (`CS-3`). For the organizer and for somebody on the
 * event; `null` for everyone else and for a kind with no cost share.
 */
export const eventCostShare = cache(async (eventId: string): Promise<CostShareView | null> =>
  readSignedIn(`${eventPath(eventId)}/cost-share`, CostShareViewSchema),
);

/**
 * TASK-211 · `RPS-5`: where this viewer stands on who pays after the match —
 * asked, choosing a split, or waiting. `null` for anybody who is not one of
 * the date's two people, and for an API that does not have the route yet.
 */
export async function eventRpsPayment(eventId: string): Promise<RpsPaymentView | null> {
  return readSignedIn(`${eventPath(eventId)}/rps/payment`, rpsPaymentViewSchema);
}

/**
 * The schemes this organizer may choose (`CS-1`, `CS-2`). Already filtered by
 * `can()` and by the administrator's catalogue, so the form offers exactly this
 * list and never `COST_SHARE_SCHEME_DEFAULTS`.
 */
export async function eventSchemes(eventId: string): Promise<readonly CostShareSchemeOption[]> {
  const page = await readSignedIn(`${eventPath(eventId)}/cost-share/schemes`, SchemeListSchema);
  return page?.items ?? [];
}

/** A theme product, as its public read answers it. `null` when it is no longer live. */
export async function themeProduct(productId: string): Promise<ThemeProduct | null> {
  try {
    return await read(`/products/${encodeURIComponent(productId)}`, ThemeProductSchema);
  } catch {
    return null;
  }
}

export async function themeProducts(ids: readonly string[]): Promise<readonly ThemeProduct[]> {
  const products = await Promise.all(ids.map(async (id) => themeProduct(id)));
  return products.filter((product): product is ThemeProduct => product !== null);
}

/** `GET /me/events?list=` — attending, hosting, saved or past. */
export async function myEvents(
  list: EventCalendarList,
  offset = 0,
  limit = MY_EVENTS_PAGE_SIZE,
): Promise<EventPage> {
  const params = new URLSearchParams({ list, limit: String(limit), offset: String(offset) });
  return (
    (await readSignedIn(`/me/events?${params.toString()}`, EventPageSchema)) ?? {
      items: [],
      total: 0,
    }
  );
}

/** RSVP settings; `null` when RSVPs are not open on this event. */
export async function rsvpSettings(eventId: string): Promise<RsvpSettingsView | null> {
  try {
    return await read(`${eventPath(eventId)}/rsvp-settings`, RsvpSettingsViewSchema);
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) return null;
    throw error;
  }
}

/**
 * The registration form builder's rules for this organizer (P100j,
 * `GET …/rsvp-settings/form-rules`), or `null` for anybody who does not edit
 * the event — the API's 404. Signed in only: the route is an editor's.
 */
export async function rsvpFormRules(eventId: string): Promise<RegistrationFormRulesView | null> {
  return readSignedIn(
    `${eventPath(eventId)}/rsvp-settings/form-rules`,
    RegistrationFormRulesViewSchema,
  );
}

/** The viewer's own RSVP, or `null`. */
export async function myRsvp(eventId: string): Promise<RsvpView | null> {
  return readSignedIn(`${eventPath(eventId)}/rsvp`, RsvpViewSchema);
}

/** Top-level comments, newest first. */
export async function eventComments(
  eventId: string,
): Promise<{ readonly items: readonly EventComment[]; readonly total: number }> {
  const params = new URLSearchParams({ sort: 'newest', limit: String(COMMENT_PAGE_SIZE) });
  return (
    (await read(`${eventPath(eventId)}/comments?${params.toString()}`, CommentPageSchema)) ?? {
      items: [],
      total: 0,
    }
  );
}

/** Replies under one comment. */
export async function commentReplies(commentId: string): Promise<readonly EventComment[]> {
  const page = await read(
    `/event-comments/${encodeURIComponent(commentId)}/replies?limit=${COMMENT_PAGE_SIZE}`,
    CommentPageSchema,
  );
  return page?.items ?? [];
}

/** The venue booking the event produced (`EVT-4`), for the organizer. */
export async function eventVenueBooking(eventId: string): Promise<VenueBooking | null> {
  return readSignedIn(`${eventPath(eventId)}/venue-booking`, VenueBookingSchema);
}

/**
 * TASK-240: the event's venue type and its details (`GET …/venue-setup`), for
 * anybody who may see the event. `null` signed out, refused or unreadable —
 * the set-up is an extra, never a reason for the page to fail.
 */
export async function eventVenueSetup(eventId: string): Promise<EventVenueSetup | null> {
  try {
    return await readSignedIn(`${eventPath(eventId)}/venue-setup`, EventVenueSetupSchema);
  } catch {
    return null;
  }
}

/**
 * TASK-251: a party's or a game's details (`GET …/occasion`), for anybody who
 * may see the event. `null` signed out, for a plain event, refused or
 * unreadable — the details are an extra, never a reason for the page to fail.
 */
export async function eventOccasion(eventId: string): Promise<EventOccasionWrite | null> {
  try {
    const view = await readSignedIn(`${eventPath(eventId)}/occasion`, EventOccasionViewSchema);
    return view?.occasion ?? null;
  } catch {
    return null;
  }
}

/**
 * TASK-260: a party's date poll, as this viewer sees it. `null` signed out,
 * with no poll (404), or unreadable.
 */
export async function datePoll(eventId: string): Promise<DatePollView | null> {
  try {
    return await readSignedIn(`${eventPath(eventId)}/date-poll`, DatePollViewSchema);
  } catch {
    return null;
  }
}

/**
 * TASK-262: a friendly game's scores, and whether this viewer may enter one.
 * `null` signed out, for anything but a game, or unreadable — the panel is an
 * extra, never a reason for the page to fail.
 */
export async function gameResults(eventId: string): Promise<GameResultList | null> {
  try {
    return await readSignedIn(`${eventPath(eventId)}/results`, GameResultListSchema);
  } catch {
    return null;
  }
}

/**
 * TASK-258b: whether the event is public, unlisted or private (`GET …/visibility`).
 * `null` signed out, refused or unreadable — the edit page then draws no choice.
 */
export async function eventVisibility(eventId: string): Promise<EventVisibility | null> {
  try {
    const view = await readSignedIn(`${eventPath(eventId)}/visibility`, EventVisibilityViewSchema);
    return view?.visibility ?? null;
  } catch {
    return null;
  }
}

/**
 * TASK-241c: whether the organizer may hold the venue's courts now, which are
 * free and the hold the event has (`GET …/venue-hold`). `null` for anybody else
 * or when unreadable: instant booking is an extra, never a reason to fail.
 */
export async function eventVenueHold(eventId: string): Promise<VenueHoldOptions | null> {
  try {
    return await readSignedIn(`${eventPath(eventId)}/venue-hold`, VenueHoldOptionsSchema);
  } catch {
    return null;
  }
}

/**
 * TASK-241d: what the organizer owes the venue for the courts (`GET
 * …/venue-payment`). `null` when nothing is owed (the route answers an empty
 * body), for anybody else, or when unreadable.
 */
export async function eventVenuePayment(eventId: string): Promise<VenueFacilityPayment | null> {
  try {
    return await readSignedIn(`${eventPath(eventId)}/venue-payment`, VenueFacilityPaymentSchema);
  } catch {
    return null;
  }
}

/**
 * TASK-243e: the venue's quote on this event's request (`GET …/venue-quote`).
 * `null` before one is sent (an empty body), for anybody else, or when unreadable.
 */
export async function eventVenueQuote(eventId: string): Promise<VenueQuote | null> {
  try {
    return await readSignedIn(`${eventPath(eventId)}/venue-quote`, VenueQuoteSchema);
  } catch {
    return null;
  }
}

/**
 * TASK-243m (`RST-6`): the series' league, or whether one may be started and why
 * not; `null` on any failure, so a league outage never takes the page down.
 */
export async function eventVenueLeague(eventId: string): Promise<VenueLeagueView | null> {
  try {
    return await readSignedIn(`${eventPath(eventId)}/venue-league`, VenueLeagueViewSchema);
  } catch {
    return null;
  }
}

/** TASK-243n: the event's place in the venue's lane waitlist; `null` on any failure. */
export async function eventVenueWaitlist(eventId: string): Promise<VenueWaitlistView | null> {
  try {
    return await readSignedIn(`${eventPath(eventId)}/venue-waitlist`, VenueWaitlistViewSchema);
  } catch {
    return null;
  }
}

/**
 * TASK-243r: the session extensions of the event's venue booking, oldest first
 * (`GET …/venue-booking/extensions`, `RST-6`). `null` on any failure, so the
 * panel is simply not drawn.
 */
export async function eventVenueExtensions(
  eventId: string,
): Promise<readonly VenueBookingExtension[] | null> {
  try {
    return await readSignedIn(
      `${eventPath(eventId)}/venue-booking/extensions`,
      VenueBookingExtensionListSchema,
    );
  } catch {
    return null;
  }
}

/** TASK-243f: the rain checks the organizer holds at this event's venue; none on any failure. */
export async function eventVenueRainChecks(eventId: string): Promise<readonly VenueRainCheck[]> {
  try {
    return (
      (await readSignedIn(
        `${eventPath(eventId)}/venue-rain-checks`,
        VenueRainCheckSchema.array(),
      )) ?? []
    );
  } catch {
    return [];
  }
}

/** Whether this account has a calendar subscription URL. */
export async function calendarFeedStatus(): Promise<CalendarFeedStatus | null> {
  return readSignedIn('/me/calendar/feed', CalendarFeedStatusSchema);
}

/** Google Calendar and Zoom connections (`EVT-8`, `EVT-9`). */
export async function integrations(): Promise<readonly IntegrationConnection[]> {
  return (await readSignedIn('/me/integrations', IntegrationListSchema)) ?? [];
}

/*
 * ---------------------------------------------------------------------------
 * The queue and the door (P86c · `RSVP-2`, `RSVP-3`)
 * ---------------------------------------------------------------------------
 *
 * All four are `readSignedIn`, so each answers `null` for the three different
 * "not for you" the API has — a visitor, an event with no queue, and a viewer
 * who is not an editor — and the page leaves the section out rather than
 * becoming an error page. The organizer's reads are 404 for everybody else by
 * design (`waitlist.service.ts`, `attendance.service.ts`), which is what makes
 * "leave it out" the right rendering and not a guess about who is asking.
 */

/** This viewer's own place in the queue, or `null` when they are not in one. */
export async function myWaitlistEntry(eventId: string): Promise<EventWaitlistEntryView | null> {
  return readSignedIn(`${eventPath(eventId)}/waitlist`, EventWaitlistEntryViewSchema);
}

/** The whole queue in `eventWaitlistLine` order — the organizer's read. */
export async function waitlistLine(eventId: string): Promise<EventWaitlistLine | null> {
  return readSignedIn(`${eventPath(eventId)}/waitlist/line`, EventWaitlistLineSchema);
}

/** The door list and the scanner's own window — for an editor *or a host*. */
export async function attendanceList(eventId: string): Promise<AttendanceList | null> {
  return readSignedIn(`${eventPath(eventId)}/attendance`, AttendanceListSchema);
}

/** `GET /me/attendance` — `RSVP-3`'s attendance history. */
export async function myAttendance(limit = 25): Promise<AttendanceHistory> {
  const params = new URLSearchParams({ limit: String(limit), offset: '0' });
  return (
    (await readSignedIn(`/me/attendance?${params.toString()}`, AttendanceHistorySchema)) ?? {
      items: [],
      total: 0,
    }
  );
}
