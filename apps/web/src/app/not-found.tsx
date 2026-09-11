/**
 * The 404 page.
 *
 * A Server Component, unlike `error.tsx`: `notFound()` is a render-time
 * decision rather than a thrown fault, so there is nothing to catch and no
 * state to reset.
 *
 * ## `connection()` opts it out of prerendering, and it has to
 *
 * Under `cacheComponents` Next tries to prerender `/_not-found` at build time —
 * where there is no request, so `getTranslations` cannot resolve a locale and
 * the build fails with `blocking-prerender-dynamic`. Awaiting `connection()` is
 * the documented way to say "this page waits for a request", which every page
 * in this app does anyway because the root layout reads the CSP nonce.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('errors');
  return { title: t('notFoundTitle'), robots: { index: false, follow: false } };
}

export default async function NotFound(): Promise<React.JSX.Element> {
  await connection();
  const t = await getTranslations('errors');

  return (
    <div className="mx-auto flex max-w-6xl flex-col items-start gap-4 px-4 py-16">
      <h1 className="text-heading-md">{t('notFoundTitle')}</h1>
      <p className="text-foreground-muted">{t('notFoundBody')}</p>
      <Button asChild>
        <Link href="/">{t('goHome')}</Link>
      </Button>
    </div>
  );
}
