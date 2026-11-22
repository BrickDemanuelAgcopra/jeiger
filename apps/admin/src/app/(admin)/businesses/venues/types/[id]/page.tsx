/**
 * Businesses ▸ Venues ▸ one venue type (TASK-240, PRD TAX-5, q1347).
 *
 * There is no read by id, so the row is found in `GET /admin/venue-types`
 * (`permission.taxonomy.read`). The editor is drawn for
 * `permission.taxonomy.edit`, the key `PATCH /admin/venue-types/:id` asks;
 * a reader sees the type's two field lists as tables instead. Nothing is
 * deleted here: a type is withdrawn by disabling it.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import type { VenueFieldDef } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { VenueTypeForm } from '@/components/taxonomy/venue-type-form';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { listCategories, listVenueTypes } from '@/lib/server/taxonomy';
import { VENUE_FIELD_TYPE_LABELS, VENUES_PATH } from '@/lib/venue-types';

export const metadata: Metadata = { title: 'Venue type' };

export default async function VenueTypePage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  const [session, types, categories] = await Promise.all([
    currentSession(),
    listVenueTypes(),
    listCategories({ kind: 'business' }),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.taxonomy.edit');

  if (!types.ok) {
    return (
      <>
        <PageHeader title="Venue type" />
        <Panel title="Venue type">
          <ReadNotice reason={types.reason} />
        </Panel>
      </>
    );
  }
  const venueType = types.data.find((row) => row.id === id);
  if (venueType === undefined) notFound();

  return (
    <>
      <PageHeader
        title={venueType.name}
        description={`${venueType.kind} · ${venueType.status} · counted in ${venueType.unitNoun}s`}
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={VENUES_PATH as Route}>
          Back to Venues
        </Link>
      </p>
      {canEdit ? (
        <Panel title="Edit">
          {categories.ok ? (
            <VenueTypeForm
              venueType={venueType}
              categories={categories.data}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={categories.reason} />
          )}
        </Panel>
      ) : (
        <>
          <FieldTable title="Facility fields" fields={venueType.facilityFields} />
          <FieldTable title="Event fields" fields={venueType.eventFields} />
          <p className="text-sm text-foreground-muted">
            Editing a venue type needs permission.taxonomy.edit, which you do not hold.
          </p>
        </>
      )}
    </>
  );
}

function FieldTable({
  title,
  fields,
}: {
  readonly title: string;
  readonly fields: readonly VenueFieldDef[];
}): React.JSX.Element {
  return (
    <Panel title={title}>
      <DataTable
        caption={title}
        empty="No fields — nothing is asked."
        columns={[
          { key: 'key', header: 'Key' },
          { key: 'label', header: 'Label' },
          { key: 'type', header: 'Type' },
          { key: 'required', header: 'Required' },
          { key: 'rule', header: 'Options or range' },
        ]}
        rows={fields.map((field) => ({
          key: field.key,
          cells: {
            key: <span className="font-mono text-xs">{field.key}</span>,
            label: field.label,
            type: VENUE_FIELD_TYPE_LABELS[field.type],
            required: field.required ? 'yes' : 'no',
            rule:
              field.options !== undefined
                ? field.options.map((option) => option.label).join(', ')
                : field.type === 'number'
                  ? `${field.min ?? 0}–${field.max ?? '∞'}${field.unit === undefined ? '' : ` ${field.unit}`}`
                  : field.type === 'text'
                    ? `up to ${field.maxLength ?? 500} characters`
                    : '—',
          },
        }))}
      />
    </Panel>
  );
}
