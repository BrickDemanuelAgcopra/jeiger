/**
 * TASK-264 (`EVT-24`, PRD §12 q1486): what the four Create Event forms added on
 * the web, for the phone — who can find an event (TASK-258b), a game's scores
 * (TASK-262), a party's date poll (TASK-260) and a going guest's "Invite a
 * friend" (TASK-260). Every read is parsed; a 404 is a missing section.
 */

import {
  DatePollPickSchema,
  DatePollViewSchema,
  DatePollVoteSchema,
  EventVisibilityViewSchema,
  GameResultListSchema,
  GameResultWriteSchema,
  MeetupInvitationsResultSchema,
  MeetupInvitationsWriteSchema,
  MyMeetupGuestSchema,
  type DatePollView,
  type EventVisibility,
  type GameResultList,
  type GameResultWrite,
  type MeetupInvitationsResult,
  type MyMeetupGuest,
} from '@jeiger/contracts';

import { ApiError, api, apiVoid } from './client';
import { IgnoredSchema } from './shapes';

const eventPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}`;

async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/* ------------------------------------------------------------- visibility */

/** `GET /events/:id/visibility` — editors only; `null` for anybody else. */
export async function visibility(eventId: string): Promise<EventVisibility | null> {
  const view = await optional(async () =>
    api({ path: `${eventPath(eventId)}/visibility` }, EventVisibilityViewSchema),
  );
  return view?.visibility ?? null;
}

export async function setVisibility(eventId: string, value: EventVisibility): Promise<void> {
  const body = EventVisibilityViewSchema.parse({ visibility: value });
  await apiVoid({ method: 'PUT', path: `${eventPath(eventId)}/visibility`, body });
}

/* ----------------------------------------------------------------- scores */

export async function gameResults(eventId: string): Promise<GameResultList | null> {
  return optional(async () => api({ path: `${eventPath(eventId)}/results` }, GameResultListSchema));
}

export async function enterGameResult(eventId: string, write: GameResultWrite): Promise<void> {
  const body = GameResultWriteSchema.parse(write);
  await api({ method: 'POST', path: `${eventPath(eventId)}/results`, body }, IgnoredSchema);
}

export async function confirmGameResult(eventId: string, resultId: string): Promise<void> {
  await api(
    {
      method: 'POST',
      path: `${eventPath(eventId)}/results/${encodeURIComponent(resultId)}/confirm`,
    },
    IgnoredSchema,
  );
}

/* -------------------------------------------------------------- date poll */

export async function datePoll(eventId: string): Promise<DatePollView | null> {
  return optional(async () => api({ path: `${eventPath(eventId)}/date-poll` }, DatePollViewSchema));
}

export async function voteDatePoll(eventId: string, options: readonly number[]): Promise<void> {
  const body = DatePollVoteSchema.parse({ options: [...options] });
  await api({ method: 'POST', path: `${eventPath(eventId)}/date-poll/vote`, body }, IgnoredSchema);
}

export async function pickDatePoll(eventId: string, option: number): Promise<void> {
  const body = DatePollPickSchema.parse({ option });
  await api({ method: 'POST', path: `${eventPath(eventId)}/date-poll/pick`, body }, IgnoredSchema);
}

/* ------------------------------------------------------- invite a friend */

/** This account's place on a Meetup's guest list, or `null`. */
export async function myMeetupGuest(eventId: string): Promise<MyMeetupGuest | null> {
  return optional(async () =>
    api({ path: `${eventPath(eventId)}/guests/me` }, MyMeetupGuestSchema.nullable()),
  );
}

/** `POST /events/:id/guests/me/invitations` — one friend, by name and email. */
export async function inviteFriend(
  eventId: string,
  friend: { readonly name: string; readonly email: string },
  idempotencyKey: string,
): Promise<MeetupInvitationsResult> {
  const body = MeetupInvitationsWriteSchema.parse({ rows: [friend] });
  return api(
    { method: 'POST', path: `${eventPath(eventId)}/guests/me/invitations`, body, idempotencyKey },
    MeetupInvitationsResultSchema,
  );
}
