/**
 * Submit a form through its action **without** React's post-action form reset
 * (P100k · TASK-100k).
 *
 * A `<form action>` is reset once its action settles, and the reset returns a
 * controlled checkbox, radio or `<select>` to its initial state while React's
 * state still says otherwise — a text box survives only because React mirrors
 * its value into the attribute the reset reads. After a refusal the boxes still
 * drawn ticked would then post nothing (the segment builder's rules, the
 * composer's picked segment). Dispatching from `onSubmit` inside a transition
 * runs the same action, `useActionState`'s pending state included, with no
 * reset. It needs JavaScript, as every form using it already did.
 */

import { startTransition } from 'react';

export function submitWithoutReset(
  dispatch: (form: FormData) => void,
): (event: React.FormEvent<HTMLFormElement>) => void {
  return (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    startTransition(() => dispatch(form));
  };
}
