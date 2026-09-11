/**
 * `/settings` — the account screen, and P28's home for the Date Mode toggle.
 *
 * `proxy.ts` has already redirected a visitor with no session cookie, so this
 * page is only reached with one. It still checks: the cookie's *presence* is a
 * routing decision and its *validity* is the API's, and a stale cookie must
 * produce a sign-in redirect rather than a page full of empty sections.
 *
 * P30 fills in the rest of this screen (profile, privacy, deletion and export).
 * P28 ships the frame plus the one section feature map §1 assigns to it.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';

import { readDatingMode } from '@/actions/mode.actions';
import { DateModeToggle } from '@/components/settings/date-mode-toggle';
import { csrfToken } from '@/lib/server/csrf';
import { RETURN_TO_PARAM, SIGN_IN_PATH } from '@/lib/routes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function SettingsPage(): Promise<React.JSX.Element> {
  const [t, csrf, datingMode] = await Promise.all([
    getTranslations('settings'),
    csrfToken(),
    readDatingMode(),
  ]);

  // `readDatingMode` answers `undefined` when there is no usable session. The
  // cookie said otherwise, so it has expired or been revoked since the proxy
  // looked — send them to sign in with somewhere to come back to.
  if (datingMode === undefined) {
    redirect(`${SIGN_IN_PATH}?${RETURN_TO_PARAM}=${encodeURIComponent('/settings')}`);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-10">
      <h1 className="text-heading-lg">{t('title')}</h1>

      <section aria-labelledby="modes-heading" className="flex flex-col gap-4">
        <h2 id="modes-heading" className="sr-only">
          {t('sections.modes')}
        </h2>
        <DateModeToggle csrf={csrf} initial={datingMode} />
      </section>
    </div>
  );
}
