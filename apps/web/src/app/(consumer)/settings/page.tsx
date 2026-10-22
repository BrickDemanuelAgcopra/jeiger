/**
 * `/settings` — the index, plus the one section feature map §1 puts here.
 *
 * P28 shipped this page with the Date Mode toggle and said P30 would fill in
 * the rest. It did not become one long page: the account, security, privacy,
 * notification and deletion sections are five different shapes of form against
 * five different endpoints, and a single screen of all of them is one nobody
 * can find anything on. This is the index over them.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Icon, cardVariants, cn } from '@jeiger/ui';

import { readDatingMode } from '@/actions/mode.actions';
import { DateModeToggle } from '@/components/settings/date-mode-toggle';
import { csrfToken } from '@/lib/server/csrf';
import { RETURN_TO_PARAM, SIGN_IN_PATH } from '@/lib/routes';

/** The sections, in the order feature map §1 lists their rows. */
const SECTIONS = [
  { href: '/settings/account', key: 'account' },
  { href: '/settings/security', key: 'security' },
  { href: '/settings/verification', key: 'verification' },
  { href: '/settings/notifications', key: 'notifications' },
  { href: '/settings/privacy', key: 'privacy' },
  { href: '/profile/privacy', key: 'profilePrivacy' },
  /*
   * P87e · `PROF-6` — the links this account has sent. Here rather than on the
   * profile, because a recommendation does not rotate (PRD §12 q674): an
   * account accumulates them, and withdrawing one is a settings act rather
   * than something to do from somebody else's page.
   */
  { href: '/settings/recommendations', key: 'recommendations' },
  // TASK-094a · `PLAN-1`: the plan screen the upgrade notices also link to.
  { href: '/plans', key: 'plans' },
  // TASK-094b · `PAY-2`: SuperSwipes, Spotlights and Notes — balances, history and packs.
  { href: '/settings/wallet', key: 'wallet' },
  // TASK-094c · `SVC-1`: quote requests and the appointments booked from them.
  { href: '/projects', key: 'projects' },
  { href: '/appointments', key: 'appointments' },
  // TASK-092i · feature map §39 "support-tier routing": ask for help, see what you asked.
  { href: '/settings/support', key: 'support' },
  { href: '/settings/danger', key: 'danger' },
] as const;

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
      <h1 className="type-h1">{t('title')}</h1>

      <nav aria-label={t('sectionsLabel')}>
        <ul className="flex flex-col gap-2">
          {SECTIONS.map((section) => (
            <li key={section.href}>
              <Link
                href={section.href}
                className={cn(
                  cardVariants({ variant: 'glass', interactive: true }),
                  'flex-row items-center justify-between gap-4 px-5 py-4 underline-offset-4 hover:underline',
                )}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="type-body-sm text-foreground">
                    {t(`index.${section.key}.title`)}
                  </span>
                  <span className="type-caption text-foreground-muted">
                    {t(`index.${section.key}.detail`)}
                  </span>
                </span>
                <Icon name="chevron-right" className="size-4 shrink-0 text-foreground-muted" />
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {/* `#date-mode`: where a card's Date Event lands without Date Mode (TASK-145). */}
      <section
        id="date-mode"
        aria-labelledby="modes-heading"
        className={cn(cardVariants({ variant: 'glass' }), 'flex flex-col gap-4 p-6')}
      >
        <h2 id="modes-heading" className="sr-only">
          {t('sections.modes')}
        </h2>
        <DateModeToggle csrf={csrf} initial={datingMode} />
      </section>
    </div>
  );
}
