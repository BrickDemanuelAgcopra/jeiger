/**
 * `/password/reset?token=…` — set a new password (`AUTH-3`).
 *
 * ## A missing token renders the "expired" message rather than a 404
 *
 * Somebody who lands here without a token has almost always followed a link
 * that was mangled by a mail client, or an old one they had bookmarked. A 404
 * tells them the page does not exist, which is both untrue and unhelpful; the
 * expired message tells them what to do next, which is request another one.
 *
 * The token is **not** validated here. Checking it before showing the form
 * would turn this page into an oracle for whether a given token is live — and
 * the API refuses an invalid one on submit anyway, which is the check that
 * matters.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { Button } from '@jeiger/ui';

import { ResetPasswordForm } from '@/components/auth/password-forms';
import { csrfToken } from '@/lib/server/csrf';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.password');
  return { title: t('resetTitle'), robots: { index: false, follow: false } };
}

export default async function ResetPasswordPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, params, csrf] = await Promise.all([
    getTranslations('auth.password'),
    searchParams,
    csrfToken(),
  ]);

  const raw = params['token'];
  const token = typeof raw === 'string' && raw.length > 0 ? raw : undefined;

  if (token === undefined) {
    return (
      <div className="flex flex-col gap-5">
        <h1 className="text-heading-md">{t('resetTitle')}</h1>
        <output className="block text-sm">{t('linkInvalid')}</output>
        <Button asChild>
          <Link href="/password/forgot">{t('forgotSubmit')}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-heading-md">{t('resetTitle')}</h1>
      <ResetPasswordForm csrf={csrf} token={token} />
    </div>
  );
}
