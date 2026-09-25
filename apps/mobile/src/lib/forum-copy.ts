/**
 * What the phone's Talk screens say (P88g · `SOC-4`). Pure — no fetch, no
 * React — so a unit test holds it to the contracts it reads.
 *
 * **Which** refusal an answer is belongs to `@jeiger/contracts`
 * (`forumRefusalOf`, `forumQuotaOf`, `detailFieldErrorsOf`, the wait units):
 * two surfaces deciding that separately could word one refusal two ways. The
 * sentences themselves are the web's English copy (`talk.*` in
 * `apps/web/messages/en.json`), because the phone has no message catalogue and
 * a reader who uses both should not meet two phrasings of one rule.
 */

import {
  broadcastWait,
  broadcastWaitUnits,
  detailFieldErrorsOf,
  forumQuotaOf,
  forumRefusalOf,
  type CategoryKind,
  type CommunityPostStatus,
  type ForumReplyBox,
  type ForumSort,
} from '@jeiger/contracts';

import { ApiError, NetworkError } from './api/client';

/* ---------------------------------------------------------------- labels */

export const FORUM_SORT_LABELS: Readonly<Record<ForumSort, string>> = {
  activity: 'Latest activity',
  newest: 'Newest',
  most_replies: 'Most replies',
};

export const FORUM_KIND_LABELS: Readonly<Record<CategoryKind, string>> = {
  business: 'Businesses',
  group: 'Groups',
  event: 'Events',
  product: 'Products',
};

/** A tombstone's title on the board, and its body on the thread. Only asked for a post that is not `published`. */
export function tombstoneTitle(status: CommunityPostStatus): string {
  return status === 'deleted' ? 'Withdrawn by its author' : 'Removed by a moderator';
}

export function tombstoneBody(status: CommunityPostStatus): string {
  return status === 'deleted' ? 'Its author withdrew this.' : 'A moderator removed this.';
}

export function plural(count: number, one: string, other: string): string {
  return `${String(count)} ${count === 1 ? one : other}`;
}

export function repliesLabel(count: number): string {
  return count === 0 ? 'No replies' : plural(count, 'reply', 'replies');
}

/* ------------------------------------------------- what replaces a form */

/** What the reply box says when it is not a form (`forumReplyBox`). */
export const REPLY_BOX_SENTENCES: Readonly<Record<Exclude<ForumReplyBox, 'reply'>, string>> = {
  signIn: 'Sign in to reply.',
  locked: 'A moderator locked this thread. Nobody can reply to it.',
  gone: 'This thread was withdrawn or removed, so it cannot be answered.',
  closed: "This city's board is not taking replies right now.",
};

export const START_SENTENCES = {
  signIn: 'Sign in to start a thread or reply.',
  closed:
    "This city's board is not taking new threads right now. You can still read, and edit or withdraw what you wrote.",
  closedNoCity:
    'New threads are not open everywhere. Choose a city above to see whether its board is taking them.',
} as const;

export const WITHDRAWN_OUTCOME =
  'Your thread was withdrawn. If anybody had replied, its page stays without its words so their replies can still be read.';

export const REPORT_COPY = {
  goesToTrustAndSafety:
    "Reports go to JEIGER's Trust & Safety team. Nobody else on the forum sees them.",
  filed: 'Thank you. Trust & Safety will look at it.',
  note: 'What is wrong with it?',
  noteOptional: 'Anything else we should know? (optional)',
} as const;

/* -------------------------------------------------------------- refusals */

/**
 * A wait worded by the units that are not zero — "3 hours 20 minutes",
 * "24 hours", never "24 hours 0 minutes" (`broadcastWaitUnits`).
 */
export function waitSentence(resetsAt: Date, now: Date): string {
  const wait = broadcastWait(resetsAt, now);
  const hours = plural(wait.hours, 'hour', 'hours');
  const minutes = plural(wait.minutes, 'minute', 'minutes');
  switch (broadcastWaitUnits(wait)) {
    case 'hoursAndMinutes': {
      return `${hours} ${minutes}`;
    }
    case 'hours': {
      return hours;
    }
    case 'minutes': {
      return minutes;
    }
    case 'now': {
      return 'a moment';
    }
  }
}

/** A failed forum write, as a screen draws it: one sentence, and a message per field. */
export interface ForumProblem {
  readonly message: string;
  /** Keyed by the API's field path — `title`, `body`, `cityId`, `categoryId`. */
  readonly fields: Readonly<Record<string, string>>;
}

/**
 * Word a failed forum write.
 *
 * A 401 is the session. Otherwise the status and `details.reason` pick the
 * refusal through `forumRefusalOf`, which never guesses a 403 it does not
 * recognise to be the flag. A module's 422 carries its field errors in
 * `details.fieldErrors` and a class-validator 400 in the envelope's own list:
 * both are read, so no "too long" becomes a bare "could not be posted".
 * Anything the forum does not name keeps the API's own sentence — except a
 * 5xx, whose message the error filter has stripped, which gets `fallback`.
 */
export function forumProblemOf(caught: unknown, fallback: string, now: Date): ForumProblem {
  if (caught instanceof NetworkError) return { message: caught.message, fields: {} };
  if (!(caught instanceof ApiError)) return { message: fallback, fields: {} };
  if (caught.isUnauthorized) {
    return { message: 'Please sign in to take part in Talk.', fields: {} };
  }

  const details = caught.envelope.details;
  const fields: Record<string, string> = {};
  for (const issue of [...caught.fieldErrors, ...detailFieldErrorsOf(details)]) {
    fields[issue.path] ??= issue.message;
  }

  const refusal = forumRefusalOf(caught.status, caught.denyReason);
  switch (refusal) {
    case 'flag': {
      return { message: "This city's board is not taking new posts right now.", fields };
    }
    case 'quota': {
      const quota = forumQuotaOf(details);
      return quota === undefined
        ? { message: caught.message, fields }
        : {
            message: `You have reached today's limit of ${String(quota.max)}. You can post again in ${waitSentence(new Date(quota.resetsAt), now)}.`,
            fields,
          };
    }
    case 'locked': {
      return { message: 'A moderator locked this thread.', fields };
    }
    case 'gone': {
      return { message: 'This post was withdrawn or removed.', fields };
    }
    case 'throttled': {
      return {
        message: 'You have sent a lot of reports today. Please try again tomorrow.',
        fields,
      };
    }
    case 'own_post': {
      return { message: 'You cannot report something you wrote.', fields };
    }
    case 'not_author': {
      return { message: 'Only its author can change this.', fields };
    }
    case 'invalid': {
      return {
        message:
          Object.keys(fields).length > 0 ? 'Please check the fields marked above.' : caught.message,
        fields,
      };
    }
    case 'not_found':
    case 'other': {
      if (Object.keys(fields).length > 0) {
        return { message: 'Please check the fields marked above.', fields };
      }
      return {
        message: caught.status >= 500 || caught.message.length === 0 ? fallback : caught.message,
        fields,
      };
    }
  }
}
