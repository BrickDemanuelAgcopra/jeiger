/**
 * `/register/phone` — registration by phone number (`AUTH-1`).
 *
 * Its own page rather than a tab on `/register`, because it is a genuinely
 * different flow: a two-step OTP exchange rather than a single submit. A form
 * whose fields change meaning halfway through is harder to use and harder to
 * label, and a page boundary is also a back button that means something.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PhoneOtpForm } from '@/components/auth/phone-otp-form';
import { csrfToken } from '@/lib/server/csrf';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.phone');
  return { title: t('title') };
}

export default async function RegisterByPhonePage(): Promise<React.JSX.Element> {
  const [t, csrf] = await Promise.all([getTranslations('auth.phone'), csrfToken()]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-heading-md">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      </div>

      <PhoneOtpForm csrf={csrf} />
    </div>
  );
}
