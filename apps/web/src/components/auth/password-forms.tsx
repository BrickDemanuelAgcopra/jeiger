'use client';

/**
 * The two halves of a password reset (`AUTH-3`).
 *
 * ## "Forgot" always reports success
 *
 * Same rule as the verification resend, and the same reason: a response that
 * differed for an unknown address would make the endpoint an account-existence
 * oracle. The copy says "if that address has an account" rather than "sent",
 * which is both honest and non-disclosing.
 *
 * The one exception is a throttle, which `forgotPasswordAction` does surface —
 * somebody hammering the form should learn to stop, and by then they have
 * already established that the endpoint rate-limits.
 *
 * ## "Reset" carries the token in a hidden field
 *
 * It arrives in the URL from the email and moves into the form, so the new
 * password posts alongside the credential that authorises the change. The
 * token never goes into a cookie: it is single-use and belongs to this one
 * submission.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Input } from '@jeiger/ui';

import { forgotPasswordAction, resetPasswordAction } from '@/actions/auth.actions';
import type { ActionResult } from '@/actions/action-result';
import {
  CsrfField,
  errorFor,
  FormError,
  FormSuccess,
  SubmitButton,
} from '@/components/forms/form-parts';

export function ForgotPasswordForm({ csrf }: { readonly csrf: string }): React.JSX.Element {
  const t = useTranslations('auth.password');
  const tf = useTranslations('auth.fields');

  const [result, formAction] = useActionState<ActionResult<null> | undefined, FormData>(
    forgotPasswordAction,
    undefined,
  );

  if (result?.ok === true) return <FormSuccess>{t('forgotSent')}</FormSuccess>;

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <CsrfField token={csrf} />
      <FormError result={result} />

      <Input
        label={tf('email')}
        name="email"
        type="email"
        autoComplete="email"
        required
        error={errorFor(result, 'email')}
      />

      <SubmitButton pendingLabel={t('forgotSubmit')}>{t('forgotSubmit')}</SubmitButton>
    </form>
  );
}

export function ResetPasswordForm({
  csrf,
  token,
}: {
  readonly csrf: string;
  readonly token: string;
}): React.JSX.Element {
  const t = useTranslations('auth.password');
  const tf = useTranslations('auth.fields');

  const [result, formAction] = useActionState<ActionResult<null> | undefined, FormData>(
    resetPasswordAction,
    undefined,
  );

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <CsrfField token={csrf} />
      <input type="hidden" name="token" value={token} />

      <FormError result={result} />

      <Input
        label={tf('newPassword')}
        name="password"
        type="password"
        autoComplete="new-password"
        required
        error={errorFor(result, 'password')}
      />

      <SubmitButton pendingLabel={t('resetSubmit')}>{t('resetSubmit')}</SubmitButton>
    </form>
  );
}
