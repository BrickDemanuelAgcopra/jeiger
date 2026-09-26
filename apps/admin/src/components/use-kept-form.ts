'use client';

/**
 * A `useActionState` form that keeps what was typed when the action refuses it.
 *
 * React 19 resets a `<form action>` once its action settles — a refusal
 * included (P88e found it on Talk, P88f on the official-events console). A form
 * whose refusal is **expected** (a 422 naming a field, a switch that is off)
 * dispatches from `onSubmit` inside a transition, which React does not reset
 * after, and keeps `action` for a browser with no JavaScript.
 *
 * Not for a form that carries a **secret**: there the reset is the point — a
 * credential field that kept its value after a save would leave it in the DOM.
 * Those forms use `action` alone.
 */

import { startTransition, useActionState } from 'react';

import type { ActionResult } from '@/actions/action-result';

type Result<T> = ActionResult<T> | undefined;

export function useKeptForm<T>(
  serverAction: (previous: Result<T>, form: FormData) => Promise<Result<T>>,
): {
  readonly result: Result<T>;
  readonly pending: boolean;
  readonly formProps: {
    readonly action: (form: FormData) => void;
    readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
} {
  const [result, dispatch, pending] = useActionState<Result<T>, FormData>(serverAction, undefined);
  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget, submitter);
    startTransition(() => {
      dispatch(data);
    });
  };
  return { result, pending, formProps: { action: dispatch, onSubmit } };
}

/** The API's message for one field path, if it named that field. */
export function fieldErrorOf<T>(result: Result<T>, path: string): string | undefined {
  if (result === undefined || result.ok) return undefined;
  return result.fieldErrors.find((error) => error.path === path)?.message;
}
