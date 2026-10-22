'use client';

/**
 * A form over one Server Action that keeps what was typed when the action
 * refuses it.
 *
 * React 19 **resets a `<form action>` once its action settles**, a refusal
 * included, so the answer that asks somebody to fix one field empties every
 * field (P88e's forum composer; TASK-130's participant row, where a phone
 * number in the wrong format took the name and the email with it). Dispatching
 * from `onSubmit` in a transition skips that reset, so uncontrolled inputs keep
 * their text; `action` stays for a browser with no JavaScript. A form that
 * should empty on success passes `resetOnSuccess` (TASK-130a): the form that
 * was submitted is reset on `result.ok`, which is exactly what React did before,
 * so only a refusal behaves differently.
 *
 * The pressed button travels with the data (`new FormData(form, submitter)`),
 * as it does in a native submit: the RSVP form's Going / Maybe / Not going are
 * three submit buttons carrying `response`.
 *
 * `pending` replaces `useFormStatus`, which only sees a submission React itself
 * dispatched. Lived in `components/forum/forum-forms.tsx` as `useForumForm`
 * until TASK-130 wanted it for an event form.
 */

import { startTransition, useActionState, useEffect, useRef } from 'react';

import type { ActionResult } from '@/actions/action-result';

export type KeptFormAction<T> = (
  previous: ActionResult<T> | undefined,
  form: FormData,
) => Promise<ActionResult<T>>;

export interface KeptFormOptions {
  /** Empty the form once the action succeeds, as React's own reset did. */
  readonly resetOnSuccess?: boolean;
}

export function useKeptForm<T>(
  serverAction: KeptFormAction<T>,
  options: KeptFormOptions = {},
): {
  readonly result: ActionResult<T> | undefined;
  readonly pending: boolean;
  readonly formProps: {
    readonly action: (form: FormData) => void;
    readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
} {
  const [result, dispatch, pending] = useActionState<ActionResult<T> | undefined, FormData>(
    serverAction,
    undefined,
  );
  const submitted = useRef<HTMLFormElement | null>(null);
  const resetOnSuccess = options.resetOnSuccess === true;

  useEffect(() => {
    if (resetOnSuccess && result?.ok === true) submitted.current?.reset();
  }, [result, resetOnSuccess]);

  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    submitted.current = event.currentTarget;
    const { submitter } = event.nativeEvent as SubmitEvent;
    const data = new FormData(event.currentTarget, submitter);
    startTransition(() => {
      dispatch(data);
    });
  };
  return { result, pending, formProps: { action: dispatch, onSubmit } };
}
