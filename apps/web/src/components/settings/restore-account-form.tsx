'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { restoreAccount } from '@/actions/account.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface RestoreAccountFormProps {
  readonly token: string;
  readonly csrf: string;
}

/** The button that redeems a restore link (`AUTH-6`). */
export function RestoreAccountForm({
  token,
  csrf,
}: RestoreAccountFormProps): React.JSX.Element {
  const t = useTranslations('account.restore');
  const [result, formAction, pending] = useActionState(restoreAccount, undefined);

  if (result?.ok === true) {
    return (
      <div className="flex flex-col gap-3">
        <output className="type-body-sm text-success">
          {t('restored')}
        </output>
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
      <FormError result={result} />
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? t('restoring') : t('restore')}
      </Button>
    </form>
  );
}
