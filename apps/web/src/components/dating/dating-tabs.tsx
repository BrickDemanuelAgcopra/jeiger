/**
 * The dating section's own navigation (feature map §15's consumer column).
 *
 * Links, not tabs: each is a page with its own URL, so a notice can deep-link
 * to one (`LIKED_YOU_DEEP_LINK`) and the back button behaves.
 */

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { LIKED_YOU_DEEP_LINK } from '@jeiger/contracts';
import { chipVariants } from '@jeiger/ui';

export const DATING_SECTIONS = [
  { href: '/dating', key: 'people' },
  { href: '/dating/discover', key: 'discover' },
  { href: LIKED_YOU_DEEP_LINK, key: 'likedYou' },
  { href: '/dating/matches', key: 'matches' },
  { href: '/dating/filters', key: 'filters' },
  { href: '/dating/settings', key: 'settings' },
  { href: '/dating/safety', key: 'safety' },
] as const;

export function DatingTabs({ current }: { readonly current: string }): React.JSX.Element {
  const t = useTranslations('dating.nav');
  return (
    <nav aria-label={t('label')}>
      <ul className="flex flex-wrap gap-2">
        {DATING_SECTIONS.map((section) => (
          <li key={section.href}>
            <Link
              href={section.href}
              aria-current={section.href === current ? 'page' : undefined}
              className={chipVariants({ size: 'sm', selected: section.href === current })}
            >
              {t(section.key)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
