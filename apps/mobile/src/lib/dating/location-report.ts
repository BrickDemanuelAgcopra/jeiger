/**
 * The one GPS fix a session reports (P73; P70's `POST /me/location/fixes`).
 *
 * **When** is not in the documents (PRD §12 q439): the fix feeds spoof
 * detection only (q418), so the phone reports one when the dater opens the
 * deck — the moment their location starts to matter — at most once per app
 * session, and only with the foreground permission granted. A denial, a missing
 * fix or a failed report is silent: nothing a dater sees depends on it, and a
 * dating screen that failed because the GPS did would punish the honest case.
 *
 * The permission prompt is asked here, not at launch: a prompt with the deck
 * behind it is one a person understands.
 */

import type { GpsFix } from '@jeiger/contracts';

export interface LocationPort {
  requestPermission(): Promise<boolean>;
  currentFix(): Promise<GpsFix | null>;
}

export type ReportFix = (fix: GpsFix) => Promise<void>;

let reported = false;

/** Whether this session has already sent its fix — the test resets it. */
export function resetLocationReport(): void {
  reported = false;
}

/** `true` when a fix was sent now. */
export async function reportFixOnce(port: LocationPort, report: ReportFix): Promise<boolean> {
  if (reported) return false;
  // Marked before the awaits: two screens mounting together must not both ask.
  reported = true;
  try {
    if (!(await port.requestPermission())) return false;
    const fix = await port.currentFix();
    if (fix === null) return false;
    await report(fix);
    return true;
  } catch {
    return false;
  }
}
