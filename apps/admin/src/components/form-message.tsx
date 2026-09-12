'use client';

/**
 * What an action said, shown near the button that ran it.
 *
 * ## Every result is announced, including the successes
 *
 * A console's controls are mostly toggles and small edits, and the visible
 * effect of a successful one is often a value that already looked like that on
 * screen. So a save with no message reads as a save that did nothing — which is
 * how somebody presses it twice, and how a config row ends up written twice with
 * two audit entries for one intention.
 *
 * `<output>` for a success — which carries an implicit polite live region —
 * and `role="alert"` for a failure. The difference is not decorative: a screen
 * reader interrupts for an alert and waits for a polite region, and a refusal is
 * the one an operator must not be able to walk away from unheard.
 *
 * ## Field errors are attached to fields, not repeated here
 *
 * `ActionFailure.fieldErrors` carries the API's own paths, and each form binds
 * them to its controls. This renders the sentence that belongs to the whole
 * submission — which is usually the API's own message, because it is already
 * written for the person reading it.
 */

import type { ActionResult } from '@/actions/action-result';

export function FormMessage({
  state,
  success,
}: {
  readonly state: ActionResult<unknown> | undefined;
  /** Copy for a success. Omit it to announce nothing on the happy path. */
  readonly success?: string;
}): React.JSX.Element | null {
  if (state === undefined) return null;

  if (state.ok) {
    if (success === undefined) return null;
    return <output className="block text-sm text-success">{success}</output>;
  }

  return (
    <p role="alert" className="text-sm text-danger">
      {state.message}
    </p>
  );
}
