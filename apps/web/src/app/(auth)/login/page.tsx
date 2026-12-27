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
 *
 * ## `referrer: no-referrer`, because `?next=` can carry a secret
 *
 * A signed-out visitor following a bearer link is sent here by `proxy.ts` with
 * the whole path **and its query** in `next` — and P87e added the first such
 * link whose route needs a session (`/r?t=…`, `PROF-6`), so the token now sits
 * in this page's own URL for the length of a sign-in. Every other bearer page
 * on this platform already sets this header for the same reason; the sign-in
 * page needed it the moment one of them stopped being public.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LIQUID_SHOW } from '@jeiger/contracts';

import { LiquidProducts } from '@/components/auth/liquid-products';
import { LoginForm } from '@/components/auth/login-form';
import { SocialButtons } from '@/components/auth/social-buttons';
import { cachedOauthProviders, cachedShowcase } from '@/lib/server/cached';
import { csrfToken } from '@/lib/server/csrf';
import { OAUTH_LANDINGS } from '@/lib/oauth-landing';
import { AFTER_SIGN_IN, safeReturnTo } from '@/lib/routes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.signIn');
  return { title: t('title'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

export default async function LoginPage({
  searchParams,
}: {
  // Next 16: `searchParams` is a promise.
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, params, csrf, providers, pictures] = await Promise.all([
    getTranslations('auth.signIn'),
    searchParams,
    csrfToken(),
    cachedOauthProviders(),
    cachedShowcase(),
  ]);

  const raw = params['next'];
  const next = safeReturnTo(typeof raw === 'string' ? raw : undefined);
  const wasReset = params['reset'] === '1';
  const wasVerified = params['verified'] === '1';
  // Set by `/auth/oauth/:provider/callback`; anything off the list says nothing.
  const oauth = params['oauth'];
  const oauthRefusal =
    typeof oauth === 'string' && (OAUTH_LANDINGS as readonly string[]).includes(oauth)
      ? oauth
      : undefined;

  return (
    <div className="flex flex-col gap-6">
      {/* TASK-307: the sign-up page's pictures, here too. */}
      {pictures.length < LIQUID_SHOW.fewest ? null : <LiquidProducts pictures={pictures} />}

      <div>
        <h1 className="type-h2">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      </div>

      {wasReset ? (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {(await getTranslations('auth.password'))('resetDone')}
        </output>
      ) : null}

      {wasVerified ? (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {(await getTranslations('auth.verifyEmail'))('verifiedSignIn')}
        </output>
      ) : null}

      {oauthRefusal === undefined ? null : (
        <p
          role="alert"
          className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
        >
          {(await getTranslations('auth.social.refused'))(oauthRefusal)}
        </p>
      )}

      <LoginForm csrf={csrf} next={next === AFTER_SIGN_IN ? undefined : next} />

      <SocialButtons providers={providers} />
    </div>
  );
}
