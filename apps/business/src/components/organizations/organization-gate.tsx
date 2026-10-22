/**
 * A section of the organization console (P101e): somebody holding nothing at
 * the organization gets the same 404 as a stranger; somebody without this
 * section's permission gets a sentence naming it, never a form that 403s.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { MyOrganization, PermissionKey } from '@jeiger/contracts';

import { glass } from '@/components/glass';
import { canAtOrganization, myOrganization } from '@/lib/server/organizations';

export type OrganizationGate =
  | { readonly ok: true; readonly organization: MyOrganization }
  | { readonly ok: false; readonly page: React.JSX.Element };

/** The organization, or a 404; with `permission`, also the sentence for a viewer without it. */
export async function gateOrganization(
  organizationId: string,
  permission?: PermissionKey,
): Promise<OrganizationGate> {
  const organization = await myOrganization(organizationId);
  if (organization === undefined) notFound();
  if (permission === undefined || canAtOrganization(organization, permission)) {
    return { ok: true, organization };
  }

  const t = await getTranslations('organizations');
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
