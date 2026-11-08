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

// TASK-228: the reader and the sentences moved to contracts so the phone app
// reads a typed row exactly as this form does; the names here are kept.
export { PARTICIPANT_FIELD_MESSAGES, participantFieldErrors } from '@jeiger/contracts';
export { typedPhoneOf as participantPhoneOf } from '@jeiger/contracts/phone';

/** Which step of the phone box's default answered (`lib/server/phone-countries.ts`). */
export type PhoneCountryStep = 'remembered' | 'edge' | 'account' | 'phone' | 'language';

/** Where the phone box's country picker starts, and why. */
export interface PhoneCountryDefault {
  readonly country: string;
  readonly step: PhoneCountryStep;
}
