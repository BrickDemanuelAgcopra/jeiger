'use client';

/**
 * Courts & spaces — TASK-241a/b (`RST-5`, PRD §12 q1348, ADR-180 §1).
 *
 * A venue's units (courts, tables, rooms) and the floors they stand on. Each
 * space is cut into cells; each unit covers some of them. One gym of four cells
 * can then hold a full court ({1,2,3,4}), two half courts ({1,2}, {3,4}) and four
 * pickleball courts ({1}…{4}), and a booking on any of them blocks the ones it
 * shares a cell with.
 *
 * With `editable` off (`venue_shared_space` off) the layout is drawn read-only:
 * the units still follow the offer's counts, one per space.
 *
 * The tree is React state posted whole as one JSON field and parsed by the
 * action with the contracts schema the API applies (the CMS editor's shape).
 * Dispatched from `onSubmit` so a refused save keeps every edit.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import type { VenueLayout, VenueLayoutWrite } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setVenueLayoutAction } from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';

interface DraftSpace {
  readonly key: string;
  readonly id: string | null;
  name: string;
  cells: number;
}

interface DraftUnit {
  readonly key: string;
  readonly id: string | null;
  venueTypeId: string;
  spaceKey: string;
  label: string;
  cells: number[];
}

let sequence = 0;
const freshKey = (prefix: string): string => {
  sequence += 1;
  return `${prefix}-new-${sequence}`;
};

/** The layout as the editor holds it: active units only (a removed one is retired). */
export function draftOf(layout: VenueLayout): { spaces: DraftSpace[]; units: DraftUnit[] } {
  return {
    spaces: layout.spaces.map((space) => ({
      key: space.id,
      id: space.id,
      name: space.name,
      cells: space.cells,
    })),
    units: layout.units
      .filter((unit) => unit.status === 'active')
      .map((unit) => ({
        key: unit.id,
        id: unit.id,
        venueTypeId: unit.venueTypeId,
        spaceKey: unit.spaceId,
        label: unit.label,
        cells: [...unit.cells],
      })),
  };
}

/** The body the action parses: spaces no unit stands on are dropped. */
export function layoutBodyOf(
  spaces: readonly DraftSpace[],
  units: readonly DraftUnit[],
): VenueLayoutWrite {
  const used = new Set(units.map((unit) => unit.spaceKey));
  return {
    spaces: spaces
      .filter((space) => used.has(space.key))
      .map((space) => ({ id: space.id, ref: space.key, name: space.name, cells: space.cells })),
    units: units.map((unit) => ({
      id: unit.id,
      venueTypeId: unit.venueTypeId,
      spaceRef: unit.spaceKey,
      label: unit.label,
      cells: unit.cells.toSorted((a, b) => a - b),
    })),
  };
}

export function VenueLayoutForm({
  businessId,
  layout,
  types,
  editable,
  csrfField,
}: {
  readonly businessId: string;
  readonly layout: VenueLayout;
  /** The types the venue offers, by id, with their names. */
  readonly types: readonly { readonly id: string; readonly name: string }[];
  readonly editable: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.units');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ units: number }> | undefined,
    FormData
  >(setVenueLayoutAction, IDLE);
  const initial = draftOf(layout);
  const [spaces, setSpaces] = useState<DraftSpace[]>(initial.spaces);
  const [units, setUnits] = useState<DraftUnit[]>(initial.units);
  const typeName = new Map(types.map((type) => [type.id, type.name]));

  const errors = state === undefined || state.ok ? [] : state.fieldErrors;

  const updateSpace = (key: string, patch: Partial<DraftSpace>): void =>
    setSpaces((list) => list.map((space) => (space.key === key ? { ...space, ...patch } : space)));
  const updateUnit = (key: string, patch: Partial<DraftUnit>): void =>
    setUnits((list) => list.map((unit) => (unit.key === key ? { ...unit, ...patch } : unit)));

  const addSpace = (): void => {
    const key = freshKey('space');
    setSpaces((list) => [...list, { key, id: null, name: t('newSpace'), cells: 4 }]);
    const first = types[0];
    if (first !== undefined) {
      setUnits((list) => [
        ...list,
        {
          key: freshKey('unit'),
          id: null,
          venueTypeId: first.id,
          spaceKey: key,
          label: t('newUnit'),
          cells: [1, 2, 3, 4],
        },
      ]);
    }
  };
  const addUnit = (spaceKey: string): void => {
    const first = types[0];
    if (first === undefined) return;
    setUnits((list) => [
      ...list,
      {
        key: freshKey('unit'),
        id: null,
        venueTypeId: first.id,
        spaceKey,
        // One part, so not "Full court" (prod walk, 2026-11-22): numbered
        // within its space until the venue names it.
        label: t('newPartUnit', {
          n: list.filter((unit) => unit.spaceKey === spaceKey).length + 1,
        }),
        cells: [1],
      },
    ]);
  };
  const removeUnit = (key: string): void =>
    setUnits((list) => list.filter((unit) => unit.key !== key));

  if (units.length === 0 && !editable) {
    return <p className="text-sm text-foreground-muted">{t('none')}</p>;
  }

  const body = layoutBodyOf(spaces, units);

  return (
    <form action={action} onSubmit={submitWithoutReset(action)} className="space-y-6">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="layout" value={JSON.stringify(body)} />

      {spaces
        .filter((space) => units.some((unit) => unit.spaceKey === space.key) || space.id === null)
        .map((space, spaceIndex) => {
          const onSpace = units.filter((unit) => unit.spaceKey === space.key);
          const cellNumbers = Array.from({ length: space.cells }, (_, index) => index + 1);
          return (
            <fieldset
              key={space.key}
              className="space-y-3 rounded-md border border-border p-3"
              data-testid="venue-space"
            >
              <legend className="px-1 type-label">{space.name}</legend>
              {editable ? (
                <div className="flex flex-wrap gap-3">
                  <label className="space-y-1 text-sm">
                    <span className="block">{t('spaceName')}</span>
                    <Input
                      value={space.name}
                      maxLength={60}
                      onChange={(event) => updateSpace(space.key, { name: event.target.value })}
                    />
                  </label>
                  <label className="space-y-1 text-sm">
                    <span className="block">{t('cells')}</span>
                    <Input
                      type="number"
                      min={1}
                      max={64}
                      value={space.cells}
                      onChange={(event) =>
                        updateSpace(space.key, {
                          cells: Math.max(1, Math.min(64, Number(event.target.value) || 1)),
                        })
                      }
                    />
                  </label>
                </div>
              ) : null}

              <ul className="space-y-3">
                {onSpace.map((unit) => {
                  const index = units.indexOf(unit);
                  const unitErrors = errors.filter((error) =>
                    error.path.startsWith(`units.${index}`),
                  );
                  return (
                    <li key={unit.key} className="space-y-2" data-testid="venue-unit">
                      {editable ? (
                        <>
                          <div className="flex flex-wrap items-end gap-3">
                            <label className="space-y-1 text-sm">
                              <span className="block">{t('label')}</span>
                              <Input
                                value={unit.label}
                                maxLength={60}
                                onChange={(event) =>
                                  updateUnit(unit.key, { label: event.target.value })
                                }
                              />
                            </label>
                            <Select
                              label={t('type')}
                              value={unit.venueTypeId}
                              onChange={(value) => updateUnit(unit.key, { venueTypeId: value })}
                              options={types.map((type) => ({ value: type.id, label: type.name }))}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => removeUnit(unit.key)}
                            >
                              {t('remove', { label: unit.label })}
                            </Button>
                          </div>
                          {space.cells > 1 ? (
                            <fieldset className="flex flex-wrap gap-3 text-sm">
                              <legend className="sr-only">
                                {t('coversCells', { label: unit.label })}
                              </legend>
                              {cellNumbers.map((cell) => (
                                <Checkbox
                                  key={cell}
                                  label={t('cell', { cell })}
                                  checked={unit.cells.includes(cell)}
                                  onCheckedChange={(on) =>
                                    updateUnit(unit.key, {
                                      cells:
                                        on === true
                                          ? [...unit.cells, cell]
                                          : unit.cells.filter((value) => value !== cell),
                                    })
                                  }
                                />
                              ))}
                            </fieldset>
                          ) : null}
                        </>
                      ) : (
                        <p className="text-sm">
                          <span className="font-medium">{unit.label}</span>{' '}
                          <span className="text-foreground-muted">
                            {typeName.get(unit.venueTypeId) ?? ''}
                            {space.cells > 1
                              ? ` · ${t('cellsList', { cells: unit.cells.join(', ') })}`
                              : ''}
                          </span>
                        </p>
                      )}
                      {unitErrors.map((error) => (
                        <p key={error.path} className="text-sm text-danger" role="alert">
                          {error.message}
                        </p>
                      ))}
                    </li>
                  );
                })}
              </ul>
              {editable ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => addUnit(space.key)}
                >
                  {t('addUnit', { space: space.name || String(spaceIndex + 1) })}
                </Button>
              ) : null}
            </fieldset>
          );
        })}

      {editable ? (
        <>
          <Button type="button" variant="secondary" onClick={addSpace}>
            {t('addSpace')}
          </Button>
          <FormMessage state={state} />
          <Button type="submit" loading={pending}>
            {tApp('save')}
          </Button>
        </>
      ) : (
        <p className="text-sm text-foreground-muted">{t('readOnly')}</p>
      )}
    </form>
  );
}
