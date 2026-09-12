/**
 * One listing's dashboard shell — the sidebar, the location switcher, and the
 * check that the caller works here at all.
 *
 * ## `notFound()` rather than a refusal page
 *
 * A `businessId` the caller holds no grant at is not "forbidden", it is *not
 * theirs* — and telling somebody "you do not have permission for this business"
 * confirms that the id names a real listing, which is a probe. 404 is the
 * answer that says nothing, and it is the same answer a made-up uuid gets.
 *
 * ## The sidebar is drawn from this membership's permissions
 *
 * Resolved **at this listing** by `GET /me/businesses`, never the flattened
 * platform-wide list. That is what makes P33's second criterion true with no
 * code naming a role: Billing Only holds one permission, so one section is
 * drawn.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { LocationSwitcher } from '@/components/shell/location-switcher';
import { Sidebar } from '@/components/shell/sidebar';
import { badgeKeysOf } from '@/lib/membership';
import { memberships } from '@/lib/server/memberships';

export default async function BusinessLayout({
  children,
  params,
}: {
  readonly children: React.ReactNode;
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, mine, t] = await Promise.all([
    params,
    memberships(),
    getTranslations(),
  ]);

  const current = mine.find((entry) => entry.id === businessId);
  if (current === undefined) notFound();

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="hidden w-56 shrink-0 border-r border-border bg-surface-muted md:block">
        <Sidebar businessId={businessId} permissions={current.permissions} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate type-label">{current.name}</span>
            <Badge size="sm">{t(`status.${current.status}`)}</Badge>
            {badgeKeysOf(current).map((key) => (
              <Badge key={key} size="sm" tone="neutral">
                {t(`badges.${key}`)}
              </Badge>
            ))}
          </div>
          {/*
           * The switcher reads the current section off the pathname itself —
           * this layout is above the page and does not know which screen is
           * showing. See `sectionOf`.
           */}
          <LocationSwitcher memberships={mine} currentId={businessId} label={t('nav.switcher')} />
        </div>

        <main id="main" className="min-w-0 flex-1 space-y-6 p-4 md:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
