/**
 * The console page's first two checks, in one place: is this a group the
 * account runs, and does it hold the section's permission **here**?
 *
 * The listing console's `PermissionRequired` tells somebody to ask the
 * listing's team manager; a group's roles are assigned by its Primary
 * Organizer, so the sentence is different and so is the component.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { MyGroup, PermissionKey } from '@jeiger/contracts';

import { glass } from '@/components/glass';
import { canAtGroup, myGroup } from '@/lib/server/groups';

export type GroupGate =
  | { readonly ok: true; readonly group: MyGroup }
  | { readonly ok: false; readonly page: React.JSX.Element };

export async function gateGroup(groupId: string, permission: PermissionKey): Promise<GroupGate> {
  const group = await myGroup(groupId);
  if (group === undefined) notFound();
  if (canAtGroup(group, permission)) return { ok: true, group };
  return { ok: false, page: await GroupPermissionRequired({ permission }) };
}

export async function GroupPermissionRequired({
  permission,
}: {
  readonly permission: PermissionKey;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('groups');
  return (
    <section className={glass('items-start gap-3 p-6')}>
      <h1 className="type-h2">{t('permissionRequired', { permission })}</h1>
      <p className="max-w-2xl text-sm text-foreground-muted">{t('askPrimary')}</p>
    </section>
  );
}
