/**
 * `/account/restore/:token` — undo a scheduled deletion (`AUTH-6`).
 *
 * The link in the deletion email, and until now it led nowhere:
 * `AUTH_LINK_PATHS.restoreAccount` has pointed at `/account/restore` since P12
 * and no page ever served it. That made the 28-day window a promise the product
 * could not keep — the email said "changed your mind?" and the button 404'd.
 *
 * ## Public, and it has to be
 *
 * A deleted account cannot authenticate — that is what the status is *for* — so
 * the single-use token **is** the credential. No session is issued on success:
 * the account is active again and its owner signs in normally.
 *
 * ## It does not redeem on render
 *
 * A `GET` that consumed a single-use token would be spent by a link preview, an
 * email scanner or a prefetch before the person ever saw the page. The button
 * is the redemption.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { RestoreAccountForm } from '@/components/settings/restore-account-form';
import { csrfToken } from '@/lib/server/csrf';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account.restore');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function RestoreAccountPage({
  params,
}: {
  readonly params: Promise<{ token: string }>;
}): Promise<React.JSX.Element> {
  const [{ token }, t, csrf] = await Promise.all([
    params,
    getTranslations('account.restore'),
    csrfToken(),
  ]);

  return (
    <div className="flex max-w-md flex-col gap-4">
      <h1 className="type-h1">{t('title')}</h1>
      <p className="type-body-sm text-foreground-muted">{t('explain')}</p>
      <RestoreAccountForm token={token} csrf={csrf} />
    </div>
  );
}
