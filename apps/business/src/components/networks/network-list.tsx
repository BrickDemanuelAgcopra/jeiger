/**
 * "Your Pro Networks" on the picker (P100f · `NET-1`, feature map §27 row 2).
 *
 * Beside the groups, with each network's approval status — a new network
 * spends its first hours `pending`. The found link is always drawn: whether
 * this account may found one is `network.create` behind `pro_networks`, which
 * the API decides when the form is sent and the form then words.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { Badge, Button, Card, CardContent } from '@jeiger/ui';
import type { MyNetwork } from '@jeiger/contracts';

import { networkConsolePath, NEW_NETWORK_PATH } from '@/lib/network-nav';

export async function NetworkList({
  networks,
}: {
  readonly networks: readonly MyNetwork[];
}): Promise<React.JSX.Element> {
  const t = await getTranslations('networks');

  return (
    <section aria-labelledby="your-networks" className="space-y-3 border-t border-border pt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="your-networks" className="type-h3">
          {t('picker.title')}
        </h2>
        <Button asChild variant="secondary">
          <Link href={NEW_NETWORK_PATH as Route} prefetch={false}>
            {t('picker.create')}
          </Link>
        </Button>
      </div>

      {networks.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('picker.empty')}</p>
      ) : (
        <ul className="space-y-3">
          {networks.map((network) => (
            <li key={network.id}>
              <Card variant="outline">
                <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
                  <div className="min-w-0 space-y-1">
                    <Link
                      href={networkConsolePath(network.id) as Route}
                      prefetch={false}
                      className="type-title text-link underline underline-offset-2"
                    >
                      {network.name}
                    </Link>
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <Badge size="sm" tone={network.status === 'approved' ? 'success' : 'warning'}>
                        {t(`status.${network.status}`)}
                      </Badge>
                      <Badge size="sm" tone="neutral">
                        {t('groupCount', { count: network.activeGroupCount })}
                      </Badge>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    {network.roles.map((role) => (
                      <Badge key={role} mono size="sm" tone="neutral">
                        {role}
                      </Badge>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
