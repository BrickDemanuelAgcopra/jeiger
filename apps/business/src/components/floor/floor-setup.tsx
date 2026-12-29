'use client';

/**
 * Setting the floor up (P97c · `RST-2`; feature map §22 row 3: floor plans,
 * server sections, tables).
 *
 * ## Each row is its own form
 *
 * A room, a section and a table each have their own route and their own
 * refusal (a room too small for its tables, a table outside its room), so
 * each is a form that saves itself and answers under itself (the P52 rule) —
 * one "save everything" would report a refusal about one row under a button
 * for all of them. A form is keyed by the page on what makes it a different
 * form (the row and its `statusChangedAt`-free fields), so a save that changes
 * the row redraws it with the stored values.
 *
 * ## Setting up needs the add-on, archiving never does
 *
 * `@Requires('guest_manager')` is on every create and change here; archiving
 * a room, a section or a table carries none, so a restaurant whose add-on
 * lapsed can still tidy its floor. The forms are drawn either way and the
 * write answers with the API's own sentence (P81b) — the page says which is
 * which above them.
 *
 * ## A section's server is chosen from the people who may work the floor
 *
 * TASK-331 answered PRD §12 q877 with a narrow read on the floor itself
 * (`GET …/floor/servers`): the people holding the reservation permission here,
 * by name. When that list is on hand the form offers it; a server the section
 * already names who is no longer on the list stays selectable, so saving the
 * name or the colour never clears them. When the list could not be read, the
 * stored id is carried back unchanged, as before.
 */

import type {
  FloorPlan,
  FloorServerOption,
  RestaurantTable,
  TableSection,
} from '@jeiger/contracts';
import { Input, Select } from '@jeiger/ui';

import {
  archivePlan,
  archiveSection,
  archiveTable,
  savePlan,
  saveSection,
  saveTable,
} from '@/actions/floor.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { TABLE_SHAPE_OPTIONS } from '@/lib/floor';

export interface FloorSetupCopy {
  readonly planName: string;
  readonly width: string;
  readonly height: string;
  readonly sortOrder: string;
  readonly sortOrderHint: string;
  readonly addPlan: string;
  readonly savePlan: string;
  readonly archivePlan: string;
  readonly archived: string;
  readonly saved: string;
  readonly sectionName: string;
  readonly colour: string;
  readonly addSection: string;
  readonly saveSection: string;
  readonly archiveSection: string;
  /** TASK-331 · the section's server. */
  readonly server: string;
  readonly serverNone: string;
  readonly serverUnnamed: string;
  readonly serverGone: string;
  readonly label: string;
  readonly minCovers: string;
  readonly maxCovers: string;
  readonly shape: string;
  readonly shapes: Readonly<Record<RestaurantTable['shape'], string>>;
  readonly x: string;
  readonly y: string;
  readonly tableWidth: string;
  readonly tableHeight: string;
  readonly rotation: string;
  readonly area: string;
  readonly noArea: string;
  readonly section: string;
  readonly noSection: string;
  readonly room: string;
  readonly addTable: string;
  readonly saveTable: string;
  readonly archiveTable: string;
}

/** A room: create when `plan` is absent, else change it. */
export function PlanForm({
  businessId,
  plan,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly plan?: FloorPlan;
  readonly csrfField: React.ReactNode;
  readonly copy: FloorSetupCopy;
}): React.JSX.Element {
  const prefix = plan === undefined ? 'plan-new' : 'plan';
  return (
    <ActionForm
      action={savePlan}
      csrfField={csrfField}
      hidden={{ businessId, planId: plan?.id ?? '' }}
      success={copy.saved}
      label={plan === undefined ? copy.addPlan : `${copy.savePlan}: ${plan.name}`}
    >
      <div className="grid items-end gap-3 sm:grid-cols-5">
        <Input
          name="name"
          label={copy.planName}
          defaultValue={plan?.name ?? ''}
          containerClassName="sm:col-span-2"
          data-testid={`${prefix}-name`}
        />
        <Input
          name="width"
          type="number"
          min={1}
          label={copy.width}
          defaultValue={plan?.width ?? ''}
          data-testid={`${prefix}-width`}
        />
        <Input
          name="height"
          type="number"
          min={1}
          label={copy.height}
          defaultValue={plan?.height ?? ''}
          data-testid={`${prefix}-height`}
        />
        <Input
          name="sortOrder"
          type="number"
          min={0}
          label={copy.sortOrder}
          hint={copy.sortOrderHint}
          defaultValue={plan?.sortOrder ?? ''}
        />
      </div>
      <Submit variant={plan === undefined ? 'primary' : 'secondary'} data-testid={`${prefix}-save`}>
        {plan === undefined ? copy.addPlan : copy.savePlan}
      </Submit>
    </ActionForm>
  );
}

/** A section: create when `section` is absent, else change it. */
export function SectionForm({
  businessId,
  section,
  servers,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly section?: TableSection;
  /** The people who may work this floor; `undefined` when the list could not be read. */
  readonly servers?: readonly FloorServerOption[] | undefined;
  readonly csrfField: React.ReactNode;
  readonly copy: FloorSetupCopy;
}): React.JSX.Element {
  const prefix = section === undefined ? 'section-new' : 'section';
  const stored = section?.staffUserId ?? '';
  const options =
    servers === undefined
      ? undefined
      : [
          { value: '', label: copy.serverNone },
          ...servers.map((server) => ({
            value: server.userId,
            label: server.name ?? copy.serverUnnamed,
          })),
          // Still named by the section, no longer on the list: kept, and said.
          ...(stored.length > 0 && !servers.some((server) => server.userId === stored)
            ? [{ value: stored, label: copy.serverGone }]
            : []),
        ];
  return (
    <ActionForm
      action={saveSection}
      csrfField={csrfField}
      hidden={{
        businessId,
        sectionId: section?.id ?? '',
        // Carried back unchanged when there is no list to choose from — see the header.
        ...(options === undefined ? { staffUserId: stored } : {}),
      }}
      success={copy.saved}
      label={section === undefined ? copy.addSection : `${copy.saveSection}: ${section.name}`}
    >
      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Input
          name="name"
          label={copy.sectionName}
          defaultValue={section?.name ?? ''}
          data-testid={`${prefix}-name`}
        />
        <Input
          name="colour"
          type="color"
          label={copy.colour}
          // A colour input always holds a lower-case `#rrggbb`, which the schema takes. A new
          // section starts at the browser's own value: a colour is the business's data, and
          // ADR-012 keeps design colours out of an app's source.
          {...(section === undefined ? {} : { defaultValue: section.colour.toLowerCase() })}
          data-testid={`${prefix}-colour`}
        />
        {options === undefined ? null : (
          <Select
            name="staffUserId"
            label={copy.server}
            defaultValue={stored}
            options={options}
            data-testid={`${prefix}-server`}
          />
        )}
        <Submit
          variant={section === undefined ? 'primary' : 'secondary'}
          data-testid={`${prefix}-save`}
        >
          {section === undefined ? copy.addSection : copy.saveSection}
        </Submit>
      </div>
    </ActionForm>
  );
}

export interface Option {
  readonly value: string;
  readonly label: string;
}

/** A table on a room: create when `table` is absent, else move, resize or relabel it. */
export function TableForm({
  businessId,
  planId,
  plans,
  table,
  areas,
  sections,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  /** The room a new table goes on. */
  readonly planId: string;
  /** Every room, so a table can be moved to another. */
  readonly plans: readonly Option[];
  readonly table?: RestaurantTable;
  /** The reservation seating areas (P81) its covers may count in. */
  readonly areas: readonly Option[];
  readonly sections: readonly Option[];
  readonly csrfField: React.ReactNode;
  readonly copy: FloorSetupCopy;
}): React.JSX.Element {
  const prefix = table === undefined ? 'table-new' : 'table';
  return (
    <ActionForm
      action={saveTable}
      csrfField={csrfField}
      hidden={{ businessId, tableId: table?.id ?? '' }}
      success={copy.saved}
      label={table === undefined ? copy.addTable : `${copy.saveTable}: ${table.label}`}
    >
      <div className="grid items-end gap-3 sm:grid-cols-4">
        <Input
          name="label"
          label={copy.label}
          defaultValue={table?.label ?? ''}
          data-testid={`${prefix}-label`}
        />
        <Input
          name="minCovers"
          type="number"
          min={1}
          label={copy.minCovers}
          defaultValue={table?.minCovers ?? ''}
          data-testid={`${prefix}-min`}
        />
        <Input
          name="maxCovers"
          type="number"
          min={1}
          label={copy.maxCovers}
          defaultValue={table?.maxCovers ?? ''}
          data-testid={`${prefix}-max`}
        />
        <Select
          name="shape"
          label={copy.shape}
          defaultValue={table?.shape ?? 'square'}
          options={TABLE_SHAPE_OPTIONS.map((shape) => ({
            value: shape,
            label: copy.shapes[shape],
          }))}
          data-testid={`${prefix}-shape`}
        />
        <Input
          name="x"
          type="number"
          min={0}
          label={copy.x}
          defaultValue={table?.x ?? ''}
          data-testid={`${prefix}-x`}
        />
        <Input
          name="y"
          type="number"
          min={0}
          label={copy.y}
          defaultValue={table?.y ?? ''}
          data-testid={`${prefix}-y`}
        />
        <Input
          name="width"
          type="number"
          min={1}
          label={copy.tableWidth}
          defaultValue={table?.width ?? ''}
          data-testid={`${prefix}-width`}
        />
        <Input
          name="height"
          type="number"
          min={1}
          label={copy.tableHeight}
          defaultValue={table?.height ?? ''}
          data-testid={`${prefix}-height`}
        />
        <Input
          name="rotation"
          type="number"
          min={0}
          max={359}
          label={copy.rotation}
          defaultValue={table?.rotation ?? ''}
        />
        <Select
          name="floorPlanId"
          label={copy.room}
          defaultValue={table?.floorPlanId ?? planId}
          options={plans}
        />
        <Select
          name="areaId"
          label={copy.area}
          defaultValue={table?.areaId ?? ''}
          options={[{ value: '', label: copy.noArea }, ...areas]}
        />
        <Select
          name="sectionId"
          label={copy.section}
          defaultValue={table?.sectionId ?? ''}
          options={[{ value: '', label: copy.noSection }, ...sections]}
          data-testid={`${prefix}-section`}
        />
      </div>
      <Submit
        variant={table === undefined ? 'primary' : 'secondary'}
        data-testid={`${prefix}-save`}
      >
        {table === undefined ? copy.addTable : copy.saveTable}
      </Submit>
    </ActionForm>
  );
}

/** Archive a room, a section or a table. Never gated by a plan. */
export function ArchiveForm({
  businessId,
  kind,
  id,
  label,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly kind: 'plan' | 'section' | 'table';
  readonly id: string;
  readonly label: string;
  readonly csrfField: React.ReactNode;
  readonly copy: FloorSetupCopy;
}): React.JSX.Element {
  const action = kind === 'plan' ? archivePlan : kind === 'section' ? archiveSection : archiveTable;
  const field = kind === 'plan' ? 'planId' : kind === 'section' ? 'sectionId' : 'tableId';
  return (
    <ActionForm
      action={action}
      csrfField={csrfField}
      hidden={{ businessId, [field]: id }}
      success={copy.archived}
      label={label}
    >
      <Submit size="sm" variant="ghost" data-testid={`${kind}-archive`}>
        {label}
      </Submit>
    </ActionForm>
  );
}
