/**
 * `/businesses/verify?token=` — confirm a business submission's contact
 * address (feature map §8 "email verify", `BIZ-1`, `BIZ-2`).
 *
 * **Opening the link spends nothing; pressing Confirm does** (TASK-254b, owner
 * 2026-12-03). The page used to redeem on render, and a mail scanner that
 * opens links ahead of the reader confirmed addresses nobody clicked. Now the
 * token rides a POST form (CSRF + same-origin, no session) to
 * `confirmBusinessContactAction`, which redirects to `?result=` — a closed list
 * read back here, so the outcome page carries no token. The token is not
 * checked before the press: a check would make the page an oracle for which
 * tokens are live, and the API refuses a bad one on the press anyway.
 *
 * Public, `noindex` and `no-referrer`, because the token rides the address bar.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { confirmBusinessContactAction } from '@/actions/business.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { csrfToken } from '@/lib/server/csrf';

const RESULTS = ['confirmed', 'expired', 'retry'] as const;
type Result = (typeof RESULTS)[number];

function resultOf(raw: string | string[] | undefined): Result | undefined {
  return RESULTS.find((value) => value === raw);
}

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
  const [t, params, csrf] = await Promise.all([
    getTranslations('auth.businessVerify'),
    searchParams,
    csrfToken(),
  ]);
  const result = resultOf(params['result']);
  const raw = params['token'];
  const token = typeof raw === 'string' && raw.length > 0 ? raw : undefined;

  if (result === 'confirmed') {
    return (
      <div className="flex flex-col gap-5" data-slot="business-verify-confirmed">
        <h1 className="type-h2">{t('confirmedTitle')}</h1>
        <output className="block text-sm">{t('confirmed')}</output>
      </div>
    );
  }

  if (token === undefined || result === 'expired') {
    return (
      <div className="flex flex-col gap-5" data-slot="business-verify-failed">
        <h1 className="type-h2">{result === 'retry' ? t('askTitle') : t('failedTitle')}</h1>
        <output className="block text-sm">{result === 'retry' ? t('retry') : t('failed')}</output>
      </div>
    );
  }

  return (
    <form
      action={confirmBusinessContactAction}
      className="flex flex-col gap-5"
      data-slot="business-verify-ask"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="token" value={token} />
      <h1 className="type-h2">{t('askTitle')}</h1>
      <p className="text-sm">{t('ask')}</p>
      <Button type="submit">{t('confirm')}</Button>
    </form>
  );
}
