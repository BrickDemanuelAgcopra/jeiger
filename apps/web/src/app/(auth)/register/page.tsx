/**
 * `/register` — email registration (`AUTH-1`).
 *
 * The social buttons are the same component the sign-in page renders, because
 * they are the same action: OAuth does not distinguish registering from signing
 * in, and `OauthService` decides which it was by whether the provider's `sub`
 * already maps to an account. Drawing two different sets of buttons would be
 * this app inventing a distinction the protocol does not have.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { LiquidProducts } from '@/components/auth/liquid-products';
import { RegisterForm } from '@/components/auth/register-form';
import { SocialButtons } from '@/components/auth/social-buttons';
import { AFTER_SIGN_IN, safeReturnTo } from '@/lib/routes';
import { cachedOauthProviders, cachedShowcase } from '@/lib/server/cached';
import { csrfToken } from '@/lib/server/csrf';

/** `referrer: no-referrer` for the sign-in page's reason: `?next=` can carry a bearer link. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.register');
  return { title: t('title'), referrer: 'no-referrer' };
}

/**
 * TASK-132 · `?next=` is validated once here, as `/login` does, so a visitor
 * who chose "Create an account" from a sign-in prompt comes back to the page
 * that asked (through `/verify-email`) instead of to the home page.
 */
export default async function RegisterPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, params, csrf, providers, pictures] = await Promise.all([
    getTranslations('auth.register'),
    searchParams,
    csrfToken(),
    cachedOauthProviders(),
    cachedShowcase(),
  ]);
  const raw = params['next'];
  const next = safeReturnTo(typeof raw === 'string' ? raw : undefined);

  return (
    <div className="flex flex-col gap-6">
      {/* TASK-306: three at a time, so fewer than two sets would only repeat. */}
      {pictures.length < 6 ? null : <LiquidProducts pictures={pictures} />}

      <div>
        <h1 className="type-h2">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      </div>

      <RegisterForm csrf={csrf} next={next === AFTER_SIGN_IN ? undefined : next} />
      <SocialButtons providers={providers} />

      {/* TASK-252 (q1480): a merchant who landed here is sent to business sign-up. */}
      <p className="text-sm" data-slot="register-business">
        {t('business')}{' '}
        <Link href="/for-business" className="text-foreground underline underline-offset-2">
          {t('businessLink')}
        </Link>
      </p>
    </div>
  );
}
