/**
 * A network console page's first two checks: is this a network the account
 * administers, and does it hold the section's permission **here**? The group
 * gate's shape (`group-gate.tsx`), with a sentence for a network: its admins
 * are added by its other admins.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { MyNetwork, PermissionKey } from '@jeiger/contracts';

import { glass } from '@/components/glass';
import { canAtNetwork, myNetwork } from '@/lib/server/networks';

export type NetworkGate =
  | { readonly ok: true; readonly network: MyNetwork }
  | { readonly ok: false; readonly page: React.JSX.Element };

export async function gateNetwork(
  networkId: string,
  permission: PermissionKey,
): Promise<NetworkGate> {
  const network = await myNetwork(networkId);
  if (network === undefined) notFound();
  if (canAtNetwork(network, permission)) return { ok: true, network };

  const t = await getTranslations('networks');
  return {
    ok: false,
    page: (
      <section className={glass('items-start gap-3 p-6')}>
        <h1 className="type-h2">{t('permissionRequired', { permission })}</h1>
        <p className="max-w-2xl text-sm text-foreground-muted">{t('askAdmin')}</p>
      </section>
    ),
  };
}
