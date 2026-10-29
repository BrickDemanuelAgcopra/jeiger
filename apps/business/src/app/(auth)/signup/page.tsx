/**
 * Create a business account (`AUTH-1`, TASK-198, PRD §12 q1305).
 *
 * Public, like `/login` (`PUBLIC_PREFIXES`), and an auth path: somebody already
 * signed in is sent on to the picker by `proxy.ts`. The account it makes is the
 * same JEIGER account the consumer site makes (q1306), and a new one lands on
 * `/start` to add or claim a listing.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { SignUpForm } from '@/components/auth/sign-up-form';
import { CsrfField } from '@/components/csrf-field';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('signUp');
  return { title: t('title') };
}

export default async function SignUpPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('signUp');

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="type-h2">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      </div>
      <SignUpForm csrfField={<CsrfField />} />
    </div>
  );
}
