/**
 * `/groups/:slug` — the frame every group tab renders inside (`GRP-1`, `GRP-2`,
 * feature map §10).
 *
 * ## Public, and privacy-aware by asking rather than deciding
 *
 * `GET /groups/:idOrSlug` is `@Public()` and answers what *this* viewer may
 * see: a pending group is a 404 to anyone but its organizers, and a private
 * group blanks what it hides and says so in `hiddenForViewer`. This layout
 * renders that answer. It never works out privacy itself — `groupVisibilityFor`
 * runs once, in the API, and a second opinion here would be the one that
 * drifts.
 *
 * ## The member count is withheld, not zero
 *
 * `memberCount: null` means the member list is hidden from this viewer, and
 * the header says "members are private" rather than "0 members", which for a
 * private community would be a claim instead of a withholding.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { GroupTabs } from '@/components/groups/group-tabs';
import { loadGroupPage } from '@/lib/server/groups';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const page = await loadGroupPage(slug);
  if (page === null) return { robots: { index: false, follow: false } };

  const { group } = page;
  return {
    title: group.name,
    // Only an approved public group belongs in a search engine — the same rule
    // that decides whether it is in `group_index`.
    robots:
      group.status === 'approved' && group.visibility === 'public'
        ? { index: true, follow: true }
        : { index: false, follow: false },
  };
}

export default async function GroupLayout({
  children,
  params,
}: {
  readonly children: React.ReactNode;
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const [{ slug }, t] = await Promise.all([params, getTranslations('groups')]);

  const page = await loadGroupPage(slug);
  if (page === null) notFound();
  const { group } = page;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge size="sm" tone="neutral">
            {t(`visibility.${group.visibility}`)}
          </Badge>
          {group.status === 'approved' ? null : (
            <Badge size="sm" tone="warning">
              {t(`status.${group.status}`)}
            </Badge>
          )}
        </div>
        <h1 className="type-h1">{group.name}</h1>
        <p className="type-body-sm text-foreground-muted">
          {group.memberCount === null
            ? t('membersPrivate')
            : t('memberCount', { count: group.memberCount })}
          {' · '}
          {t(`policy.${group.membershipPolicy}`)}
        </p>
      </header>

      <GroupTabs
        slug={group.slug}
        navLabel={t('tabs.label')}
        labels={{
          about: t('tabs.about'),
          events: t('tabs.events'),
          members: t('tabs.members'),
          discussions: t('tabs.discussions'),
        }}
      />

      {children}
    </div>
  );
}
