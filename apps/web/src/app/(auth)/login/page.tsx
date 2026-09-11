/**
 * `/login` — password sign-in (`AUTH-2`).
 *
 * A Server Component that does three things and hands the rest to the client:
 * mints the CSRF token (which needs `cookies()`), reads the available social
 * providers from the cached anonymous endpoint, and validates the `?next=`
 * parameter before it reaches a redirect.
 *
 * `safeReturnTo` runs **here** as well as inside the action. An unvalidated
 * `next` is an open redirect, and validating it once at the boundary means the
 * value the form carries is already safe rather than trusted-until-checked.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { LoginForm } from '@/components/auth/login-form';
import { SocialButtons } from '@/components/auth/social-buttons';
import { cachedOauthProviders } from '@/lib/server/cached';
import { csrfToken } from '@/lib/server/csrf';
import { AFTER_SIGN_IN, safeReturnTo } from '@/lib/routes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.signIn');
  return { title: t('title') };
}

export default async function LoginPage({
  searchParams,
}: {
  // Next 16: `searchParams` is a promise.
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, params, csrf, providers] = await Promise.all([
    getTranslations('auth.signIn'),
    searchParams,
    csrfToken(),
    cachedOauthProviders(),
  ]);

  const raw = params['next'];
  const next = safeReturnTo(typeof raw === 'string' ? raw : undefined);
  const wasReset = params['reset'] === '1';

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-heading-md">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      </div>

      {wasReset ? (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {(await getTranslations('auth.password'))('resetDone')}
        </output>
      ) : null}

      <LoginForm csrf={csrf} next={next === AFTER_SIGN_IN ? undefined : next} />

      <SocialButtons providers={providers} />
    </div>
  );
}
