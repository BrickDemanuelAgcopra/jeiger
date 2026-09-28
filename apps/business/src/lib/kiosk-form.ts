/**
 * Reading the kiosk's two forms (P81b, the full kiosk P97c · `RST-2`; feature
 * map §22 row 4: "self check-in, language, party size, requests").
 *
 * Pure and client-importable, so the unit suite holds each reader to the
 * contracts schema the API applies — `KioskWaitlistJoinSchema` and
 * `KioskCheckInSchema` — without a tablet.
 *
 * ## Requests are keys, ticked
 *
 * A request button submits its key (`request`), never its label: the host
 * reads it in their own language whatever the guest's, which is why
 * `kiosk.request_options` is a list of keys (q870). A key the screen was not
 * offered is sent anyway and the API refuses what it does not list — this
 * reader does not keep a second copy of the options.
 *
 * ## An address is kept only with consent and a number
 *
 * The schema's own rule (q873): an email with the consent box unticked, or
 * with no number, is refused on the `email` box with the schema's sentence. An
 * empty email box is no address at all, never an empty string.
 */

import {
  KioskCheckInSchema,
  KioskWaitlistJoinSchema,
  type KioskCheckIn,
  type KioskWaitlistJoin,
} from '@jeiger/contracts';

import { failure, fromZod } from '@/actions/action-result';
import type { FormParse } from '@/lib/reservation-form';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function optional(form: FormData, name: string): string | null {
  const value = text(form, name);
  return value.length === 0 ? null : value;
}

/** Every ticked request, in the order the screen drew them. */
function requests(form: FormData): string[] {
  return form.getAll('request').filter((value): value is string => typeof value === 'string');
}

export function readKioskJoin(form: FormData): FormParse<KioskWaitlistJoin> {
  const rawSize = text(form, 'partySize');
  if (!/^\d+$/u.test(rawSize) || Number.parseInt(rawSize, 10) < 1) {
    return {
      ok: false,
      failure: failure('How many people are in your party?', {
        fieldErrors: [
          { path: 'partySize', code: 'invalid', message: 'A whole number above zero.' },
        ],
        code: 'validation_failed',
      }),
    };
  }
  const parsed = KioskWaitlistJoinSchema.safeParse({
    partySize: Number.parseInt(rawSize, 10),
    guestName: text(form, 'guestName'),
    phone: optional(form, 'phone'),
    note: optional(form, 'note'),
    requests: requests(form),
    locale: optional(form, 'locale'),
    email: optional(form, 'email'),
    // A checkbox sends nothing when it is not ticked.
    emailConsent: form.get('emailConsent') !== null,
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'That could not be added to the line.') };
}

export function readKioskCheckIn(form: FormData): FormParse<KioskCheckIn> {
  const parsed = KioskCheckInSchema.safeParse({
    code: text(form, 'code'),
    requests: requests(form),
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    failure: parsed.error.issues.some((issue) => issue.path[0] === 'code')
      ? failure('Enter the code from your confirmation.', {
          fieldErrors: [{ path: 'code', code: 'required', message: 'Required.' }],
          code: 'validation_failed',
        })
      : fromZod(parsed.error, 'That could not be checked in.'),
  };
}
