/**
 * Groups ▸ Roles (feature map §10's Roles row, Super Admin column).
 *
 * > "RBAC permission matrix (`permission.group.edit`, `permission.event.cancel`…)"
 *
 * §10 asks the Super Admin for the **matrix**, not for a directory of who holds
 * what — "Assign" is in the Business/Organizer column, at a group's own scope,
 * and who holds a role *at one group* is on that group's page. So this screen
 * is the six organizer roles and the cells they hold, read out of the RBAC
 * catalogue that `apps/api` upserts on every deploy.
 *
 * ## It reads the catalogue directly, and that is not a shortcut
 *
 * `roles`, `permissions` and `role_permissions` are **upserted from
 * `packages/contracts/src/rbac.ts` on every deploy** — unlike `config` and
 * `feature_flags`, whose rows are decisions somebody made. The catalogue is
 * therefore the same object the database holds and the guard enforces, and
 * `/system/roles-permissions` reads it back over HTTP precisely to prove that.
 * Doing it again here would be a second network round-trip to confirm a
 * compile-time constant; a link to that console is the honest version.
 *
 * There is nothing to write. `/admin/roles` offers no write either: a role is
 * not an administrator's decision, it is the product's.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@jeiger/ui';
import { PERMISSIONS, ROLES } from '@jeiger/contracts';

import { PageHeader, Panel } from '@/components/panel';
import { DataTable } from '@/components/table';

export const metadata: Metadata = { title: 'Group Roles' };

/** The scopes §10's ladder lives at. A network admin is on the same ladder. */
const GROUP_SCOPES = new Set(['group', 'network']);

export default async function GroupRolesPage(): Promise<React.JSX.Element> {
  const roles = ROLES.filter((role) => GROUP_SCOPES.has(role.scope));
  const byKey = new Map(PERMISSIONS.map((permission) => [permission.key, permission]));

  return (
    <>
      <PageHeader
        title="Group roles"
        description="§10’s organizer ladder and what each rung may do, as the catalogue defines it. These rows are upserted from packages/contracts on every deploy rather than edited, so an auditor with psql reads the same matrix the guard enforces — which is why there is nothing to change here."
      />

      <Panel
        title="The ladder"
        description="Every role held at a group or a network, with the permissions it confers. A permission is always asked at a scope: holding permission.event.cancel at one group says nothing about any other."
      >
        <DataTable
          caption="Organizer roles and the permissions each one confers"
          columns={[
            { key: 'role', header: 'Role' },
            { key: 'scope', header: 'Scope' },
            { key: 'permissions', header: 'Permissions' },
          ]}
          rows={roles.map((role) => ({
            key: role.key,
            cells: {
              role: (
                <div className="min-w-40">
                  <div className="font-medium">{role.label}</div>
                  <div className="font-mono text-xs text-foreground-subtle">{role.key}</div>
                </div>
              ),
              scope: <Badge tone="neutral">{role.scope}</Badge>,
              permissions: (
                <ul className="space-y-0.5">
                  {role.permissions.map((key) => (
                    <li key={key} className="font-mono text-xs">
                      {key}
                      {byKey.get(key)?.mutating === false ? (
                        <span className="ml-1 text-foreground-subtle">(read)</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ),
            },
          }))}
          empty="The catalogue defines no group-scoped role, which would be a build problem rather than an empty console."
        />
      </Panel>

      <Panel title="Where grants are made">
        <p className="text-sm text-foreground-muted">
          Granting one of these is the organizers’ own decision, at their own group, through{' '}
          <span className="font-mono">permission.group.roles</span>. An administrator’s door onto a
          single group is its page — which lists who holds what — and the recovery path when nobody
          does is the force transfer there. The full internal matrix, read back from the database
          rather than from the catalogue, is on{' '}
          <Link href="/system/roles-permissions" className="underline underline-offset-2">
            System ▸ Roles &amp; Permissions
          </Link>
          .
        </p>
      </Panel>
    </>
  );
}
