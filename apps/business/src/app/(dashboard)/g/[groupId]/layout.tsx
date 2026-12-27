/**
 * The organizer console for one group (P51 · `GRP-1`..`GRP-4`, feature map §10
 * Business/Organizer column).
 *
 * The group twin of `/b/:businessId`'s layout. It 404s for a group this account
 * holds no organizer role at — `GET /me/groups` is the list — which is the same
 * answer a stranger gets, so the console cannot be used to find out which
 * groups exist.
 *
 * The status badge is the first thing on every page, because §10's approval
 * workflow means a new group spends its first hours `pending` and every section
 * behaves differently until a reviewer decides.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, glassFrames } from '@jeiger/ui';

import { CanProvider } from '@/components/can/can-provider';
import { glassAs } from '@/components/glass';
import { GroupSidebar } from '@/components/groups/group-sidebar';
import { MobileNav } from '@/components/shell/mobile-nav';
import { myGroup } from '@/lib/server/groups';

export default async function GroupConsoleLayout({
  children,
  params,
}: {
  readonly children: React.ReactNode;
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const [{ groupId }, t] = await Promise.all([params, getTranslations('groups')]);

  const current = await myGroup(groupId);
  if (current === undefined) notFound();

  return (
    <div className="flex min-h-0 flex-1 gap-3 p-3">
      {/*
       * The sidebar and the bar above the page are floating glass panels
       * (TASK-117u); the sidebar stays in view under the sticky header.
       */}
      <aside className="hidden w-56 shrink-0 md:block">
        <div
          className={glassAs(
            glassFrames.tall,
            'sticky top-20 max-h-[calc(100dvh-5.75rem)] overflow-y-auto',
          )}
        >
          <GroupSidebar groupId={groupId} permissions={current.permissions} />
        </div>
      </aside>
      <MobileNav title={current.name}>
        <GroupSidebar groupId={groupId} permissions={current.permissions} />
      </MobileNav>

      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div
          className={glassAs(glassFrames.strip, 'flex-row flex-wrap items-center gap-2 px-4 py-2')}
        >
          <span className="truncate type-label">{current.name}</span>
          <Badge size="sm" tone={current.status === 'approved' ? 'success' : 'warning'}>
            {t(`status.${current.status}`)}
          </Badge>
          <Badge size="sm" tone="neutral">
            {t(`visibility.${current.visibility}`)}
          </Badge>
        </div>

        <main id="main" className="min-w-0 flex-1 space-y-6 px-1 py-3 md:px-3">
          {/* ADR-177: gates below answer for this group, as its routes do. */}
          <CanProvider key={groupId} groupId={groupId}>
            {children}
          </CanProvider>
        </main>
      </div>
    </div>
  );
}
