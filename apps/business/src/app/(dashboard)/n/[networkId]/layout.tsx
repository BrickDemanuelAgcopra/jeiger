/**
 * The console for one Pro Network (P100f · `NET-1`, feature map §27 row 2
 * "Network dashboard").
 *
 * The group console's twin. It 404s for a network this account does not
 * administer — `GET /me/networks` is the list — which is what a stranger gets
 * too, so the console cannot be used to find out which networks exist. The
 * status badge is on every page, because a new network spends its first hours
 * `pending` and every section behaves differently until an administrator
 * decides.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, glassFrames } from '@jeiger/ui';

import { CanProvider } from '@/components/can/can-provider';
import { glassAs } from '@/components/glass';
import { NetworkSidebar } from '@/components/networks/network-sidebar';
import { MobileNav } from '@/components/shell/mobile-nav';
import { myNetwork } from '@/lib/server/networks';

export default async function NetworkConsoleLayout({
  children,
  params,
}: {
  readonly children: React.ReactNode;
  readonly params: Promise<{ networkId: string }>;
}): Promise<React.JSX.Element> {
  const [{ networkId }, t] = await Promise.all([params, getTranslations('networks')]);

  const current = await myNetwork(networkId);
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
          <NetworkSidebar networkId={networkId} permissions={current.permissions} />
        </div>
      </aside>
      <MobileNav title={current.name}>
        <NetworkSidebar networkId={networkId} permissions={current.permissions} />
      </MobileNav>

      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div
          className={glassAs(glassFrames.strip, 'flex-row flex-wrap items-center gap-2 px-4 py-2')}
        >
          <span className="truncate type-label">{current.name}</span>
          <Badge size="sm" tone={current.status === 'approved' ? 'success' : 'warning'}>
            {t(`status.${current.status}`)}
          </Badge>
        </div>

        <main id="main" className="min-w-0 flex-1 space-y-6 px-1 py-3 md:px-3">
          {/* ADR-177: gates below answer for this network, as its routes do. */}
          <CanProvider key={networkId} networkId={networkId}>
            {children}
          </CanProvider>
        </main>
      </div>
    </div>
  );
}
