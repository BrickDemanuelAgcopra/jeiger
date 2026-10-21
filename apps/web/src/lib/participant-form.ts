/**
 * What the participant row (`EVT-6`) does with what was typed before the API
 * sees it, and the sentence each box gets when it is refused (TASK-130).
 *
 * A phone number is read the way people write one: spaces, dashes, dots and
 * brackets are dropped, so `+1 (415) 555-0123` is `+14155550123`. The leading
 * `+` is still required — without it the country is a guess, and a number
 * guessed into the wrong country is an invitation to a stranger.
 *
 * zod's own messages ("Invalid email address", "Expected an E.164 phone
 * number") are replaced by one sentence per box, and the "neither an email nor
 * a phone" rule — which the contracts schema hangs on `email` — is said beside
 * both boxes, since either one fixes it.
 */

import type { FieldError } from '@jeiger/contracts';
import type { z } from 'zod';

const PHONE_PUNCTUATION = /[\s().-]/gu;

export const PARTICIPANT_FIELD_MESSAGES = {
  name: "Enter the person's name.",
  email: 'Enter an email address, for example name@example.com.',
  phone: 'Use international format, for example +14155550123.',
  contact: 'Add an email address or a phone number.',
} as const;

/** `undefined` stays `undefined`; anything else loses its punctuation. */
export function participantPhoneOf(typed: string | undefined): string | undefined {
  if (typed === undefined) return undefined;
  const phone = typed.replace(PHONE_PUNCTUATION, '');
  return phone.length === 0 ? undefined : phone;
}

/** One error per box, worded for the person filling the row in. */
export function participantFieldErrors(error: z.ZodError): FieldError[] {
  const byBox = new Map<string, FieldError>();
  for (const issue of error.issues) {
    const box = String(issue.path[0] ?? '');
    if (box === 'email' && issue.code === 'custom') {
      for (const contact of ['email', 'phone'] as const) {
        byBox.set(contact, {
          path: contact,
          code: issue.code,
          message: PARTICIPANT_FIELD_MESSAGES.contact,
        });
      }
      continue;
    }
    if ((box === 'name' || box === 'email' || box === 'phone') && !byBox.has(box)) {
      byBox.set(box, { path: box, code: issue.code, message: PARTICIPANT_FIELD_MESSAGES[box] });
    }
  }
  return [...byBox.values()];
}
