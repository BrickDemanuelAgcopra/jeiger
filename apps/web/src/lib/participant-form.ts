/**
 * What the participant row (`EVT-6`) does with what was typed before the API
 * sees it, and the sentence each box gets when it is refused (TASK-130).
 *
 * A phone number is read the way people write one: spaces, dashes, dots and
 * brackets are dropped, so `+1 (415) 555-0123` is `+14155550123`.
 *
 * ## The country is chosen, never guessed (TASK-133, PRD §12 q1236)
 *
 * A number typed as it is dialled at home — `0917 123 4567` — is read for the
 * country the person picked beside the box (it starts on their region's and is
 * always shown), with `libphonenumber-js`'s full metadata, into E.164:
 * `+639171234567`. A number that is not valid for that country is refused, so
 * a wrong pick never invites a stranger. A number typed **with** `+` is read as
 * written, whatever the picker says, exactly as before (the API holds it to
 * E.164). TASK-130's rule was "never guessed"; this keeps it — the country is
 * the person's choice, and it is on the screen.
 *
 * zod's own messages ("Invalid email address", "Expected an E.164 phone
 * number") are replaced by one sentence per box, and the "neither an email nor
 * a phone" rule — which the contracts schema hangs on `email` — is said beside
 * both boxes, since either one fixes it.
 */

import type { FieldError } from '@jeiger/contracts';
import { isSupportedCountry, parsePhoneNumberFromString } from 'libphonenumber-js/max';
import type { z } from 'zod';

const PHONE_PUNCTUATION = /[\s().-]/gu;

/** Which step of the phone box's default answered (`lib/server/phone-countries.ts`). */
export type PhoneCountryStep = 'remembered' | 'edge' | 'account' | 'phone' | 'language';

/** Where the phone box's country picker starts, and why. */
export interface PhoneCountryDefault {
  readonly country: string;
  readonly step: PhoneCountryStep;
}

export const PARTICIPANT_FIELD_MESSAGES = {
  name: "Enter the person's name.",
  email: 'Enter an email address, for example name@example.com.',
  phone: 'Check the number for the country chosen, or start it with + and the country code.',
  contact: 'Add an email address or a phone number.',
} as const;

/**
 * What the API is sent for a typed phone number. `undefined` stays
 * `undefined`. With a leading `+` it is the number without its punctuation;
 * without one it is the E.164 form for `country` when the number is valid
 * there, and otherwise the typed digits, which the schema then refuses with
 * the phone box's sentence.
 */
export function participantPhoneOf(
  typed: string | undefined,
  country?: string | undefined,
): string | undefined {
  if (typed === undefined) return undefined;
  const phone = typed.replace(PHONE_PUNCTUATION, '');
  if (phone.length === 0) return undefined;
  if (phone.startsWith('+') || country === undefined || !isSupportedCountry(country)) return phone;
  const parsed = parsePhoneNumberFromString(phone, country);
  return parsed?.isValid() === true ? parsed.number : phone;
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
