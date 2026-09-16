'use client';

/**
 * One form, one Server Action, one result line — the shape every small control
 * in this console has (P51; moved up from `components/groups/` by P54, which
 * wanted the same thing for a venue request's Accept / Decline).
 *
 * The console has dozens of small writes — approve, ban, lock, revoke, accept —
 * and each is a `<form>` so it posts with scripting off and carries the CSRF
 * field. This is the part they all repeat: the action state, the hidden fields,
 * and the message announced when it settles (`FormMessage`: `role="alert"` on a
 * failure, an `<output>` on success).
 */

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { Button, type ButtonProps } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { FormMessage } from '@/components/form-message';

export type ConsoleAction<T> = (
  previous: ActionResult<T> | undefined,
  form: FormData,
) => Promise<ActionResult<T>>;

export function ActionForm<T>({
  action,
  csrfField,
  hidden,
  success,
  className,
  label,
  children,
}: {
  readonly action: ConsoleAction<T>;
  readonly csrfField: React.ReactNode;
  readonly hidden: Readonly<Record<string, string>>;
  /** Announced when the write succeeds. Omit for a write whose result is the re-render. */
  readonly success?: string;
  readonly className?: string;
  /** An accessible name, for a form whose purpose its button alone does not say. */
  readonly label?: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [state, formAction] = useActionState<ActionResult<T> | undefined, FormData>(action, IDLE);

  return (
    <form action={formAction} aria-label={label} className={className ?? 'space-y-3'}>
      {csrfField}
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      <FormMessage state={state} {...(success === undefined ? {} : { success })} />
    </form>
  );
}

/** A submit button that shows the enclosing form is in flight. */
export function Submit({
  children,
  ...props
}: Omit<ButtonProps, 'type' | 'loading'> & {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" loading={pending} {...props}>
      {children}
    </Button>
  );
}
