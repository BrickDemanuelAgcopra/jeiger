/**
 * Profiles ▸ Field Catalog (`PROF-3`, `TAX-2`, feature map §2, §40).
 *
 * ## The catalogue is closed, and the screen says so once
 *
 * There is no "add a field" form because there is no route: a field's `key` and
 * `type` shape every stored answer, so adding or retyping one is a migration.
 * Saying that at the top, once, is better than an operator hunting for a button
 * that was deliberately not built.
 *
 * ## Grouped by section, in position order
 *
 * That is the order a profile form renders them in, so "why is this above that"
 * is answerable by looking rather than by reading a number.
 */

import type { Metadata } from 'next';
import { PROFILE_FIELD_COUNT } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { ProfileFieldRow } from '@/components/profiles/profile-field-row';
import { can } from '@/lib/operator';
import { bySection, listProfileFields } from '@/lib/server/profiles';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Field Catalog' };

export default async function FieldCatalogPage(): Promise<React.JSX.Element> {
  const [session, fields] = await Promise.all([currentSession(), listProfileFields()]);
  const canEdit = session !== undefined && can(session, 'permission.catalog.edit');

  return (
    <>
      <PageHeader
        title="Field Catalog"
        description="Every field a profile may carry, what it demands, and where. The catalogue is seeded from packages/contracts and is closed — a key and a type shape every stored answer, so adding or retyping a field is a migration rather than an edit."
      />

      {canEdit ? null : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.catalog.read</span> and not{' '}
          <span className="font-mono">permission.catalog.edit</span>, so this page shows the
          catalogue and offers no editors.
        </output>
      )}

      {fields.ok ? (
        fields.data.length === 0 ? (
          <Panel title="Fields">
            <EmptyNotice>
              No fields are catalogued. That is not a valid state —{' '}
              <span className="font-mono">PROFILE_FIELDS</span> in{' '}
              <span className="font-mono">@jeiger/contracts</span> seeds{' '}
              <span className="font-mono">{PROFILE_FIELD_COUNT}</span>, so this means the seed has
              not been run against this database.
            </EmptyNotice>
          </Panel>
        ) : (
          [...bySection(fields.data)].map(([section, rows]) => (
            <Panel
              key={section}
              title={section}
              description={`${rows.length} field${rows.length === 1 ? '' : 's'}, in the order a profile form shows them.`}
            >
              <div>
                {rows.map((field) => (
                  <ProfileFieldRow
                    key={field.id}
                    field={field}
                    canEdit={canEdit}
                    csrfField={<CsrfField />}
                  />
                ))}
              </div>
            </Panel>
          ))
        )
      ) : (
        <Panel title="Fields">
          <ReadNotice reason={fields.reason} />
        </Panel>
      )}
    </>
  );
}
