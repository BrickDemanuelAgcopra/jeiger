'use client';

/**
 * "Send the verification email again" (`AUTH-3`).
 *
 * ## It always reports success
 *
 * `resendVerificationAction` answers the same way whether or not the address
 * belongs to an account, because `AcknowledgementResponseSchema`'s own note is
 * the rule: "a 404 for an unknown address turns either endpoint into an
 * account-existence oracle, which on a dating platform is a disclosure in its
 * own right".
 *
 * So the copy is deliberately non-committal — it says a message is on its way
 * if the address has an account, not that one was sent. Anything more specific
 * would be the oracle the endpoint is written to avoid.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Input } from '@jeiger/ui';

import { resendVerificationAction } from '@/actions/auth.actions';
import type { ActionResult } from '@/actions/action-result';
import {
  CsrfField,
  errorFor,
  FormError,
  FormSuccess,
  SubmitButton,
} from '@/components/forms/form-parts';

export function ResendVerification({ csrf }: { readonly csrf: string }): React.JSX.Element {
  const t = useTranslations('auth.verifyEmail');
  const tf = useTranslations('auth.fields');

  const [result, formAction] = useActionState<ActionResult<null> | undefined, FormData>(
    resendVerificationAction,
    undefined,
  );

  if (result?.ok === true) return <FormSuccess>{t('resent')}</FormSuccess>;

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

      <SubmitButton pendingLabel={t('resending')}>{t('resend')}</SubmitButton>
    </form>
  );
}
