'use client';

/**
 * Create a business account (`AUTH-1`, TASK-198, PRD §12 q1305).
 *
 * The consumer site's register form, field for field: display name, email,
 * password, the CAPTCHA widget (nothing while the provider is `none`), the
 * terms sentence. The password rule is the API's (`PasswordSchema` plus
 * `security.password_min_length`), so it is not restated here — the field
 * shows the server's sentence when it refuses.
 *
 * ## An address that already has an account signs in right here
 *
 * The one sentence, then the sign-in form inline with the address still
 * filled from what was typed and `next=/start`. Not a link to `/login?email=`:
 * an address in a URL is kept by ingress access logs and browser history, and
 * PII stays out of logs (CLAUDE.md; prod operator, 2026-10-27).
 *
 * It submits from `onSubmit`, not `<form action>`, so a refusal keeps what was
 * typed (`.claude/rules/web-consoles.md`).
 *
 * ## The address carried is the one submitted
 *
 * It is read from the submitted `FormData`, not tracked by `onChange`: an
 * address typed or autofilled before hydration reaches the form data but no
 * change handler, so the inline sign-in came up empty. Linux WebKit did that
 * under load on main (runs 40520872259, 40644408856, 40647159692; TASK-198c).
 */

import Link from 'next/link';
import type { Route } from 'next';
import { useActionState, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { signUpAction } from '@/actions/sign-up.actions';
import { CaptchaField } from '@/components/auth/captcha-field';
import { SignInForm } from '@/components/auth/sign-in-form';
import { FormMessage } from '@/components/form-message';
import { ONBOARDING_PATH, SIGN_IN_PATH } from '@/lib/routes';
import { EMAIL_TAKEN } from '@/lib/sign-up';

export function SignUpForm({
  csrfField,
}: {
  /** Rendered on the server — see `login/page.tsx`. */
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('signUp');
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    signUpAction,
    undefined,
  );
  const [, startTransition] = useTransition();
  const [email, setEmail] = useState('');

  const errorFor = (name: string): string | undefined => {
    if (state === undefined || state.ok) return undefined;
    return state.fieldErrors.find((error) => error.path === name)?.message;
  };

  if (state !== undefined && !state.ok && state.code === EMAIL_TAKEN) {
    return (
      <section className="space-y-4" data-testid="sign-in-instead">
        <FormMessage state={state} />
        <h2 className="type-h3">{t('signInTitle')}</h2>
        <SignInForm next={ONBOARDING_PATH} email={email.trim()} csrfField={csrfField} />
      </section>
    );
  }

  const submit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const sent = data.get('email');
    setEmail(typeof sent === 'string' ? sent : '');
    startTransition(() => action(data));
  };

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="sign-up-form" noValidate>
      {csrfField}

      <Input
        name="displayName"
        label={t('displayName')}
        autoComplete="nickname"
        error={errorFor('displayName')}
      />
      <Input
        name="email"
        type="email"
        label={t('email')}
        autoComplete="email"
        required
        error={errorFor('email')}
      />
      <Input
        name="password"
        type="password"
        label={t('password')}
        autoComplete="new-password"
        required
        error={errorFor('password')}
      />

      {/* Renders nothing when `NEXT_PUBLIC_CAPTCHA_PROVIDER` is `none`. */}
      <CaptchaField />

      <FormMessage state={state} />

      <Button type="submit" fullWidth loading={pending}>
        {t('submit')}
      </Button>

      <p className="text-xs text-foreground-muted">{t('terms')}</p>
      <p className="text-sm">
        {t('haveAccount')}{' '}
        <Link href={SIGN_IN_PATH as Route} className="underline underline-offset-2">
          {t('signIn')}
        </Link>
      </p>
    </form>
  );
}
