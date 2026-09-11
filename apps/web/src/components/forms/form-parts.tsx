'use client';

/**
 * The pieces every form in this app repeats: the CSRF field, the error summary,
 * the field-error lookup, and the submit button's pending state.
 *
 * Written once because the alternative is a dozen forms each with its own idea
 * of how an error is announced — and an error a screen reader never hears is an
 * error the user cannot fix (WCAG 3.3.1).
 *
 * Lived under `components/auth/` until P29, when the review composer, the
 * add-a-business form and the report forms all wanted the same four pieces.
 * Nothing here was ever specific to authentication; the folder was.
 */

import { useFormStatus } from 'react-dom';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { FieldError } from '@jeiger/contracts';

import { CSRF_FIELD } from '@/lib/csrf-field';
import type { ActionResult } from '@/actions/action-result';

/**
 * The hidden double-submit token.
 *
 * Rendered by the *server* component that owns the form and passed down, because
 * minting it needs `cookies()`. A client component cannot produce one.
 */
export function CsrfField({ token }: { readonly token: string }): React.JSX.Element {
  return <input type="hidden" name={CSRF_FIELD} value={token} />;
}

/**
 * The form-level error, announced when it appears.
 *
 * `role="alert"` rather than `aria-live="polite"`: a failed sign-in is the
 * thing the user is waiting on, and it should interrupt. Field-level messages
 * are polite and belong on the control, which `@jeiger/ui`'s `Input` already
 * does through its `error` prop.
 */
export function FormError<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  if (result === undefined || result.ok) return null;

  return (
    <p
      role="alert"
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
    >
      {result.message}
    </p>
  );
}

/** The message for one field, or `undefined`. Fed to `Input`'s `error` prop. */
export function errorFor<T>(result: ActionResult<T> | undefined, path: string): string | undefined {
  if (result === undefined || result.ok) return undefined;
  return result.fieldErrors.find((error: FieldError) => error.path === path)?.message;
}

/**
 * A submit button that knows the form is in flight.
 *
 * `useFormStatus` reads the *enclosing* form's state, which is why this is a
 * separate component — the hook returns `pending: false` when called in the
 * component that renders the `<form>` itself.
 */
export function SubmitButton({
  children,
  pendingLabel,
  className,
}: {
  readonly children: React.ReactNode;
  readonly pendingLabel: string;
  readonly className?: string;
}): React.JSX.Element {
  const { pending } = useFormStatus();

  return (
    <Button type="submit" loading={pending} className={className}>
      {pending ? pendingLabel : children}
    </Button>
  );
}

/** A success line, announced politely — nothing is waiting on it. */
export function FormSuccess({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
      {children}
    </output>
  );
}

/** Re-exported so a form can label its own submit without a second import. */
export function useAuthCopy(section: string): (key: string) => string {
  return useTranslations(`auth.${section}`);
}
