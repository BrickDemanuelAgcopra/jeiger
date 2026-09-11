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
import { getTranslations } from 'next-intl/server';

import { RegisterForm } from '@/components/auth/register-form';
import { SocialButtons } from '@/components/auth/social-buttons';
import { cachedOauthProviders } from '@/lib/server/cached';
import { csrfToken } from '@/lib/server/csrf';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.register');
  return { title: t('title') };
}

export default async function RegisterPage(): Promise<React.JSX.Element> {
  const [t, csrf, providers] = await Promise.all([
    getTranslations('auth.register'),
    csrfToken(),
    cachedOauthProviders(),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-heading-md">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      </div>

      <RegisterForm csrf={csrf} />
      <SocialButtons providers={providers} />
    </div>
  );
}
