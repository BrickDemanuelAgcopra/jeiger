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
 * should empty on success does so itself, on `result.ok`.
 *
 * `pending` replaces `useFormStatus`, which only sees a submission React itself
 * dispatched. Lived in `components/forum/forum-forms.tsx` as `useForumForm`
 * until TASK-130 wanted it for an event form.
 */

import { startTransition, useActionState } from 'react';

import type { ActionResult } from '@/actions/action-result';

export type KeptFormAction<T> = (
  previous: ActionResult<T> | undefined,
  form: FormData,
) => Promise<ActionResult<T>>;

export function useKeptForm<T>(serverAction: KeptFormAction<T>): {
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
  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => {
      dispatch(data);
    });
  };
  return { result, pending, formProps: { action: dispatch, onSubmit } };
}
