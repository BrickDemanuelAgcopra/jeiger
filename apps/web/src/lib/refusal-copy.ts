/**
 * Which refusals this app has a sentence for (P86c · TASK-086c).
 *
 * The API's envelope carries the module's own code at `details.reason`
 * (`ApiError.denyReason`), and a surface may word the ones it knows: "there is
 * still room, just say Yes" is a better sentence than `waitlist_not_full`.
 * Anything **outside** its list keeps the API's own message, because a wording
 * this app invented for a code it does not recognise would be a guess about
 * what went wrong — and `gift-checkout.tsx` established the shape at P76.
 *
 * `lib/` rather than `lib/server/`: every caller is a Client Component, and
 * `server-boundary.test.ts` fails a client file that can reach a `server-only`
 * module transitively.
 */

/** `true` where this app has its own sentence for the code. */
export function isKnownRefusal(codes: readonly string[], code: string | undefined): boolean {
  return code !== undefined && codes.includes(code);
}
