/**
 * `/account/email/:token` — confirm a new address (`AUTH-3`, P30).
 *
 * Public, because the link is clicked from a mail client and by then the
 * session that asked may be on another device entirely.
 *
 * Confirming ends **every** session on the account, this one included: the
 * credential that can reset the password has moved. So the page says so before
 * it happens and again after, rather than leaving somebody to discover it by
 * being signed out.
 *
 * Like the restore link, it does not redeem on render — a single-use token
 * spent by an email scanner is a change somebody never got to make.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { ConfirmEmailForm } from '@/components/settings/confirm-email-form';
import { csrfToken } from '@/lib/server/csrf';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account.confirmEmail');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function ConfirmEmailPage({
  params,
}: {
  readonly params: Promise<{ token: string }>;
}): Promise<React.JSX.Element> {
  const [{ token }, t, csrf] = await Promise.all([
    params,
    getTranslations('account.confirmEmail'),
    csrfToken(),
  ]);

  return (
    <div className="flex max-w-md flex-col gap-4">
      <h1 className="type-h1">{t('title')}</h1>
      <p className="type-body-sm text-foreground-muted">{t('explain')}</p>
      <ConfirmEmailForm token={token} csrf={csrf} />
    </div>
  );
}
