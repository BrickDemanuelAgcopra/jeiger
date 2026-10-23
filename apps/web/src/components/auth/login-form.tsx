'use client';

/**
 * Password sign-in (`AUTH-2`).
 *
 * ## A challenge is a state change, not an error
 *
 * `loginAction` answers either a session — in which case it redirects and this
 * component never re-renders — or an MFA challenge. The challenge swaps the
 * form for `MfaForm` in place rather than navigating, so the `mfaToken` stays
 * in memory and never touches a URL, a cookie or the browser history.
 *
 * ## `useActionState`, so it works without JavaScript
 *
 * The form posts to a Server Action. With scripting enabled React intercepts
 * it and renders the result; with scripting disabled the browser posts it and
 * the server redirects. The only thing lost is the in-place MFA swap, which
 * degrades to the `/mfa` page.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Input } from '@jeiger/ui';

import { loginAction, type LoginOutcome } from '@/actions/auth.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, errorFor, FormError, SubmitButton } from '@/components/forms/form-parts';
import { MfaForm } from '@/components/auth/mfa-form';

export interface LoginFormProps {
  readonly csrf: string;
  /** Where to land after signing in. Validated server-side by `safeReturnTo`. */
  readonly next?: string | undefined;
}

export function LoginForm({ csrf, next }: LoginFormProps): React.JSX.Element {
  const t = useTranslations('auth.signIn');
  const tf = useTranslations('auth.fields');

  const [result, formAction] = useActionState<ActionResult<LoginOutcome> | undefined, FormData>(
    loginAction,
    undefined,
  );

  const challenge = result?.ok === true ? result.data.challenge : undefined;
  if (challenge !== undefined) {
    return <MfaForm csrf={csrf} challenge={challenge} next={next} />;
  }

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <CsrfField token={csrf} />
      {next === undefined ? null : <input type="hidden" name="next" value={next} />}

      <FormError result={result} />

      <Input
        label={tf('email')}
        name="email"
        type="email"
        autoComplete="email"
        // `webauthn` lets a passkey be offered in the browser's own autofill,
        // which is `AUTH-4`'s "biometric" path without a separate button.
        required
        error={errorFor(result, 'email')}
      />

      <Input
        label={tf('password')}
        name="password"
        type="password"
        autoComplete="current-password"
        required
        error={errorFor(result, 'password')}
      />

      <SubmitButton pendingLabel={t('submitting')}>{t('submit')}</SubmitButton>

      <div className="flex flex-col gap-1 text-sm">
        <Link href="/password/forgot" className="text-foreground underline underline-offset-2">
          {t('forgotPassword')}
        </Link>
        <Link href="/register/phone" className="text-foreground underline underline-offset-2">
          {t('usePhone')}
        </Link>
      </div>

      {/*
        TASK-132 · the way to an account from here. Somebody sent to sign in
        from a card action has no account more often than a forgotten password,
        and `next` rides along so registering lands them where they started.
      */}
      <p className="text-sm">
        {t('noAccount')}{' '}
        <Link
          href={next === undefined ? '/register' : `/register?next=${encodeURIComponent(next)}`}
          className="text-foreground underline underline-offset-2"
        >
          {t('createAccount')}
        </Link>
      </p>
    </form>
  );
}
