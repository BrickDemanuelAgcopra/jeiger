'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { confirmEmailChange } from '@/actions/account.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface ConfirmEmailFormProps {
  readonly token: string;
  readonly csrf: string;
}

/**
 * The button that redeems a change-of-address link (`AUTH-3`).
 *
 * On success every session ends, so the only useful thing left on the page is
 * the way back in — and the count of devices that were signed out, because a
 * silent mass revocation reads as a bug to the person it happens to.
 */
export function ConfirmEmailForm({ token, csrf }: ConfirmEmailFormProps): React.JSX.Element {
  const t = useTranslations('account.confirmEmail');
  const [result, formAction, pending] = useActionState(confirmEmailChange, undefined);

  if (result?.ok === true) {
    return (
      <div className="flex flex-col gap-3">
        <output className="type-body-sm text-success">
          {t('confirmed', { email: result.data.email })}
        </output>
        <p className="type-caption text-foreground-muted">
          {t('signedOut', { count: result.data.sessionsRevoked })}
        </p>
        <Button asChild className="self-start">
          <Link href="/login">{t('signIn')}</Link>
        </Button>
      </div>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <CsrfField token={csrf} />
      <input type="hidden" name="token" value={token} />
      <p className="type-caption text-foreground-subtle">{t('willSignOut')}</p>
      <FormError result={result} />
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? t('confirming') : t('confirm')}
      </Button>
    </form>
  );
}
