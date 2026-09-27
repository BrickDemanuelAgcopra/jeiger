'use client';

/**
 * A secret shown the one time it exists anywhere a person can see it (P93c).
 *
 * The API answered it in the create or rotate response and keeps only a hash
 * or a sealed copy it never reads back out — so this component, holding the
 * action's own result, is the only place it is drawn (P81b's kiosk rule). It
 * is not written to storage, not put in a URL, and is gone on the next
 * navigation; the words say so before anybody needs them to.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

export function SecretOnce({
  subject,
  secret,
  clientId,
  testId,
}: {
  readonly subject: string;
  readonly secret: string;
  readonly clientId?: string | undefined;
  readonly testId: string;
}): React.JSX.Element {
  const t = useTranslations('developer.secret');
  const [copied, setCopied] = useState(false);

  return (
    <div
      className="flex flex-col gap-3 rounded-md border border-warning bg-surface p-4"
      data-testid={testId}
    >
      <p className="text-sm font-medium">{t('heading', { subject })}</p>
      <p className="text-sm text-foreground-muted">{t('once')}</p>
      {clientId === undefined ? null : (
        <Input
          label={t('clientId')}
          value={clientId}
          readOnly
          mono
          data-testid={`${testId}-client-id`}
        />
      )}
      <Input
        label={t('secret')}
        value={secret}
        readOnly
        mono
        onFocus={(event) => event.currentTarget.select()}
        data-testid={`${testId}-value`}
      />
      <div className="flex items-center gap-3">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => {
            navigator.clipboard.writeText(secret).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          {t('copy')}
        </Button>
        {copied ? <output className="text-sm text-foreground-muted">{t('copied')}</output> : null}
      </div>
    </div>
  );
}
