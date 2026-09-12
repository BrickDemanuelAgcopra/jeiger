/**
 * Staff sign-in.
 *
 * A Server Component that renders one Client Component, because the form is a
 * two-step state machine — password, then a second factor — and `useActionState`
 * is what holds the challenge between them.
 *
 * ## `?next=` is validated on the way *out*, not on the way in
 *
 * `proxy.ts` sets it to the path that was refused. It is read here and handed
 * to the action, which runs it through `safeReturnTo` before redirecting —
 * because an unvalidated `next` is the whole of the open-redirect bug class,
 * and the validation belongs at the point of use rather than at the point of
 * display.
 */

import type { Metadata } from 'next';

import { SignInForm } from '@/components/auth/sign-in-form';
import { CsrfField } from '@/components/csrf-field';
import { RETURN_TO_PARAM } from '@/lib/routes';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const raw = params[RETURN_TO_PARAM];
  const next = typeof raw === 'string' ? raw : undefined;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="type-h2">JEIGER Admin</h1>
        <p className="text-sm text-foreground-muted">
          Sign in with your staff account. Everything you do here is recorded against it.
        </p>
      </div>

      {/*
       * The CSRF field is rendered on the server and passed in, because the
       * token comes from the request headers `proxy.ts` mirrored it onto — a
       * Client Component cannot read those.
       */}
      <SignInForm next={next} csrfField={<CsrfField />} />
    </div>
  );
}
