'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { requestDataExport } from '@/actions/account.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

/**
 * Ask for a copy of everything (`AUTH-6`).
 *
 * Asking again while one is building returns the same request rather than
 * starting a second build, and `privacy.export_cooldown_hours` bounds how often
 * a new one may be started — GDPR Art. 12(5)'s allowance for manifestly
 * excessive repeat requests. A 429 here is the policy working, so the message
 * the API sends is shown as-is rather than reworded as a failure.
 */
export function ExportRequest({ csrf }: { readonly csrf: string }): React.JSX.Element {
  const t = useTranslations('settings.privacy');
  const [result, formAction, pending] = useActionState(requestDataExport, undefined);

  if (result?.ok === true) {
    return (
      <output className="type-body-sm text-success">{t('requested')}</output>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-2">
      <CsrfField token={csrf} />
      <FormError result={result} />
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? t('requesting') : t('requestExport')}
      </Button>
    </form>
  );
}
