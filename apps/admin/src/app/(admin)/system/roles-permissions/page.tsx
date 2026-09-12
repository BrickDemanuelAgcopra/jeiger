/**
 * System ▸ Roles & Permissions (`CFG-2`, feature map §38, §40).
 *
 * ## The matrix is read-only, and that is a guarantee rather than a limitation
 *
 * `roles`, `permissions` and `role_permissions` are **upserted from
 * `packages/contracts/src/rbac.ts` on every deploy** — unlike `config` and
 * `feature_flags`, whose rows are administrator decisions. So an auditor with
 * `psql` reads the same matrix the code enforces, `/admin/roles` offers no
 * write, and neither does this page. Making a cell editable here would break
 * that guarantee at the first save.
 *
 * Changing the matrix is a change to `rbac.ts`, reviewed as code.
 *
 * ## What *is* editable is who holds which role
 *
 * That is `user_roles`, and it is granted from a person's own page —
 * `/users/<id>` — where the operator can see who they are granting to. A grant
 * form on this screen would ask somebody to paste a user id next to a role
 * list, which is how the wrong account becomes a Super Admin.
 *
 * ## The mutating column is the Read-only Auditor
 *
 * `rbac.ts` derives that role as every internal permission whose `mutating`
 * flag is false. Showing the flag makes the derivation legible: an auditor
 * reading this page can see exactly which permissions that role does and does
 * not get, without anybody maintaining a second list of them.
 */

import type { Metadata } from 'next';

import { PageHeader, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { roleCatalogue } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Roles & Permissions' };

export default async function RolesPermissionsPage(): Promise<React.JSX.Element> {
  const catalogue = await roleCatalogue();

  return (
    <>
      <PageHeader
        title="Roles & Permissions"
        description="The sixteen internal roles, the business and organizer roles, and the permission matrix they resolve to. Upserted from the catalogue on every deploy, so this is what the API enforces."
      />

      {!catalogue.ok ? (
        <Panel title="Matrix">
          <ReadNotice reason={catalogue.reason} />
        </Panel>
      ) : (
        <>
          <Panel
            title="Permissions"
            description="A permission is always asked at a scope; scope_id NULL means every scope, which is how the Super Admin works with no special case."
          >
            <TableScroll>
              <table className="w-full text-sm">
                <caption className="sr-only">
                  Every permission, whether it mutates, and the scopes it can be held at.
                </caption>
                <thead>
                  <tr className="text-left text-foreground-muted">
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Key
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Label
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Mutating
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      Scopes
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {catalogue.data.permissions.map((permission) => (
                    <tr key={permission.key} className="border-t border-border align-top">
                      <td className="py-1.5 pr-4 font-mono text-xs">{permission.key}</td>
                      <td className="py-1.5 pr-4">{permission.label}</td>
                      <td className="py-1.5 pr-4 font-mono text-xs">
                        {permission.mutating ? 'yes' : 'no'}
                      </td>
                      <td className="py-1.5 font-mono text-xs">{permission.scopes.join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </Panel>

          <Panel
            title="Roles"
            description="What each role grants. A grant is made from an account's own page, not from here."
          >
            <div className="space-y-4">
              {catalogue.data.roles.map((role) => (
                <article key={role.key} className="border-t border-border pt-3">
                  <h3 className="font-mono text-sm font-medium">
                    {role.key}{' '}
                    <span className="font-body font-normal text-foreground-muted">
                      ({role.scope})
                    </span>
                  </h3>
                  <p className="text-sm text-foreground-muted">{role.description}</p>
                  <p className="mt-1 font-mono text-xs break-all text-foreground-subtle">
                    {role.permissions.length === 0
                      ? 'grants no permission'
                      : role.permissions.join(' · ')}
                  </p>
                </article>
              ))}
            </div>
          </Panel>
        </>
      )}

      <Panel title="Why nothing here is editable">
        <p className="text-sm text-foreground-muted">
          The matrix ships with the code. It is upserted from{' '}
          <code className="font-mono">packages/contracts/src/rbac.ts</code> on every deploy, which
          is what makes &ldquo;what the database says&rdquo; and &ldquo;what the API enforces&rdquo;
          the same sentence. Changing a role&rsquo;s permissions is a change to that file, reviewed
          as code and deployed — not a form. Granting a role to somebody is a different act
          entirely, and it is on their page.
        </p>
      </Panel>
    </>
  );
}
