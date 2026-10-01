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
import { Badge } from '@jeiger/ui';

import { NetworkSidebar } from '@/components/networks/network-sidebar';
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
    <div className="flex min-h-0 flex-1">
      <aside className="hidden w-56 shrink-0 border-r border-border bg-surface-muted md:block">
        <NetworkSidebar networkId={networkId} permissions={current.permissions} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <span className="truncate type-label">{current.name}</span>
          <Badge size="sm" tone={current.status === 'approved' ? 'success' : 'warning'}>
            {t(`status.${current.status}`)}
          </Badge>
        </div>

        <main id="main" className="min-w-0 flex-1 space-y-6 p-4 md:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
