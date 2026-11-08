/**
 * The sentence each participant box (`EVT-6`) gets when it is refused
 * (TASK-130), for every surface that draws the row.
 *
 * zod's own messages ("Invalid email address", "Expected an E.164 phone
 * number") are replaced by one sentence per box, and the "neither an email nor
 * a phone" rule — which `EventParticipantWriteSchema` hangs on `email` — is
 * said beside both boxes, since either one fixes it. The web drew these first
 * (`apps/web/src/lib/participant-form.ts`); the phone draws the same row, so
 * the words moved here rather than into a second copy (TASK-228).
 */

import type { z } from 'zod';

import type { FieldError } from './errors.js';

export const PARTICIPANT_FIELD_MESSAGES = {
  name: "Enter the person's name.",
  email: 'Enter an email address, for example name@example.com.',
  phone: 'Check the number for the country chosen, or start it with + and the country code.',
  contact: 'Add an email address or a phone number.',
} as const;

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
