/**
 * One link an editor wrote (P90b · `CMS-1`).
 *
 * `CmsLinkSchema` admits a same-origin path or an `https:` URL and nothing
 * else, and the API refused anything else at publish. So this has two cases:
 * a path goes through `next/link` (a client navigation, prefetched), and an
 * `https:` URL leaves the site in a new tab with `rel="noopener noreferrer"`
 * — nothing about the reader's page is handed to a site an editor linked to.
 *
 * Anything that is neither is drawn as text rather than as a link: the schema
 * is the API's promise, and this is where the web holds it to that.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { useTranslations } from 'next-intl';
import { cmsLinkIsExternal } from '@jeiger/contracts';

import { isSafeCmsPath } from '@/lib/cms-view';

/** Anchor attributes pass through, so a `Button asChild` can style it. */
export type CmsLinkProps = Omit<
  React.AnchorHTMLAttributes<HTMLAnchorElement>,
  'href' | 'target' | 'rel'
> & {
  readonly href: string;
  readonly children: React.ReactNode;
};

export function CmsLink({ href, className, children, ...rest }: CmsLinkProps): React.JSX.Element {
  const t = useTranslations('cms');
  if (cmsLinkIsExternal(href)) {
    return (
      <a {...rest} href={href} target="_blank" rel="noopener noreferrer" className={className}>
        {children}
        <span className="sr-only"> {t('opensInNewTab')}</span>
      </a>
    );
  }
  if (isSafeCmsPath(href)) {
    return (
      <Link {...rest} href={href as Route} className={className}>
        {children}
      </Link>
    );
  }
  return <span className={className}>{children}</span>;
}
