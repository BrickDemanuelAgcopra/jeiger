/**
 * `/password/forgot` — request a reset link (`AUTH-3`).
 *
 * `robots: noindex` on this and every other auth page: a sign-in form in a
 * search index is a phishing target that borrows JEIGER's ranking, and there is
 * nothing here worth finding by search.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { ForgotPasswordForm } from '@/components/auth/password-forms';
import { csrfToken } from '@/lib/server/csrf';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.password');
  return { title: t('forgotTitle'), robots: { index: false, follow: false } };
}

export default async function ForgotPasswordPage(): Promise<React.JSX.Element> {
  const [t, csrf] = await Promise.all([getTranslations('auth.password'), csrfToken()]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-heading-md">{t('forgotTitle')}</h1>
        <p className="text-sm text-foreground-muted">{t('forgotSubtitle')}</p>
      </div>

      <ForgotPasswordForm csrf={csrf} />
    </div>
  );
}
