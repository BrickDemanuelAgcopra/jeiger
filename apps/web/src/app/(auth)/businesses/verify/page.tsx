/**
 * `/businesses/verify?token=` — confirm a business submission's contact
 * address (feature map §8 "email verify", `BIZ-1`).
 *
 * The API has mailed this link since the §8 queue shipped, and no page
 * answered it: every listing added on prod sat unapprovable (found walking the
 * flow, 2026-11-22). Like `/verify-email`, it redeems on render — the link is
 * the credential, single-use and expiring, and the API answers the same
 * refusal for unknown, spent and expired — and it is public, `noindex` and
 * `no-referrer`, because the token rides the address bar.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { verifyBusinessContactAction } from '@/actions/business.actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.businessVerify');
  return {
    title: t('title'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function BusinessVerifyPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, params] = await Promise.all([getTranslations('auth.businessVerify'), searchParams]);
  const raw = params['token'];
  const token = typeof raw === 'string' ? raw : undefined;
  const result = token === undefined ? undefined : await verifyBusinessContactAction(token);
  const ok = result?.ok === true;

  return (
    <div className="flex flex-col gap-5">
      <h1 className="type-h2">{ok ? t('confirmedTitle') : t('failedTitle')}</h1>
      <output className="block text-sm">{ok ? t('confirmed') : t('failed')}</output>
    </div>
  );
}
