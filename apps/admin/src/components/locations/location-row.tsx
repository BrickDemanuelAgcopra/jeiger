'use client';

/**
 * One location: what it is, and — behind a disclosure — how to change it.
 *
 * A hierarchy screen lists hundreds of rows and an operator edits one. Drawing
 * fifteen inputs per row would be a page that takes a second to render and
 * cannot be scanned at all, so the summary is a table row and the editor is a
 * native `<details>`: keyboard-operable, printable, and open by URL fragment
 * with no JavaScript involved in the disclosure itself.
 *
 * ## The boundary editor is separate, because the API separates it
 *
 * `PUT /admin/locations/:id/boundary` exists so renaming a country does not
 * mean re-uploading its outline. The point count is shown against
 * `geo.max_polygon_points` after an upload, because that is the limit that
 * refuses the next one and the number is what tells somebody to simplify.
 *
 * ## Delete says what to do instead
 *
 * The API refuses a delete while the row has children, and for a place JEIGER
 * has merely stopped operating in the right answer is `supported: false` — the
 * row stays, addresses still resolve, discovery excludes it. A destructive
 * control whose better alternative is one checkbox away needs the alternative
 * named beside it rather than in a runbook.
 */

import { useActionState } from 'react';
import { Badge, Button, Input } from '@jeiger/ui';
import type { LocationKind } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { deleteLocationAction, setBoundaryAction } from '@/actions/locations.actions';
import { FormMessage } from '@/components/form-message';
import { LocationForm } from '@/components/locations/location-form';
import type { AdminLocation } from '@/lib/server/locations';

export function LocationRow({
  location,
  kind,
  parents,
  parentName,
  canEdit,
  csrfField,
}: {
  readonly location: AdminLocation;
  readonly kind: LocationKind;
  readonly parents: readonly AdminLocation[];
  /** Resolved by the screen from its own parent read; `undefined` at the root. */
  readonly parentName: string | undefined;
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [boundaryState, boundaryAction, boundaryPending] = useActionState<
    ActionResult<{ points: number }> | undefined,
    FormData
  >(setBoundaryAction, undefined);

  const [deleteState, deleteAction, deletePending] = useActionState<
    ActionResult<{ id: string }> | undefined,
    FormData
  >(deleteLocationAction, undefined);

  return (
    <article className="space-y-2 border-t border-border py-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">
            {location.name}
            {location.code === null ? null : (
              <span className="ml-2 font-mono text-xs text-foreground-subtle">{location.code}</span>
            )}
          </h3>
          <p className="font-mono text-xs text-foreground-subtle">
            {location.slug}
            {parentName === undefined ? '' : ` · under ${parentName}`}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {location.featured ? (
            <Badge mono size="sm" tone="uv">
              featured
            </Badge>
          ) : null}
          <Badge mono size="sm" tone={location.supported ? 'success' : 'warning'}>
            {location.supported ? 'supported' : 'unsupported'}
          </Badge>
          {location.hasPolygon ? (
            <Badge mono size="sm">
              boundary
            </Badge>
          ) : null}
          {location.timezone === null ? null : (
            <Badge mono size="sm">
              {location.timezone}
            </Badge>
          )}
        </div>
      </header>

      {canEdit ? (
        <details className="space-y-3">
          <summary className="cursor-pointer text-xs text-foreground-muted">Edit</summary>

          <div className="space-y-4 pt-3">
            <LocationForm kind={kind} location={location} parents={parents} csrfField={csrfField} />

            <form action={boundaryAction} className="space-y-2 border-t border-border pt-3">
              {csrfField}
              <input type="hidden" name="id" value={location.id} />
              <input type="hidden" name="kind" value={kind} />
              <Input
                name="boundary"
                label="Boundary (GeoJSON)"
                mono
                hint={
                  location.hasPolygon
                    ? 'A Polygon or MultiPolygon. Empty clears the stored boundary.'
                    : 'A Polygon or MultiPolygon — the geometry itself, not a Feature wrapper.'
                }
                error={fieldError(boundaryState, 'boundary')}
              />
              <Button type="submit" size="sm" variant="ghost" loading={boundaryPending}>
                {location.hasPolygon ? 'Replace the boundary' : 'Upload a boundary'}
              </Button>
              <FormMessage
                state={boundaryState}
                success={
                  boundaryState?.ok === true && boundaryState.data.points === 0
                    ? 'Boundary cleared.'
                    : `Saved — ${boundaryState?.ok === true ? boundaryState.data.points : 0} points, repaired with ST_MakeValid.`
                }
              />
            </form>

            <form
              action={deleteAction}
              className="flex flex-wrap items-center gap-3 border-t border-border pt-3"
            >
              {csrfField}
              <input type="hidden" name="id" value={location.id} />
              <input type="hidden" name="kind" value={kind} />
              <Button type="submit" size="sm" variant="ghost" loading={deletePending}>
                Remove this {kind}
              </Button>
              <span className="text-xs text-foreground-muted">
                Refused while it has children. If JEIGER has simply stopped operating here, untick{' '}
                <strong>Supported</strong> instead — the row stays, so an address here still
                resolves and a report still says where it came from.
              </span>
            </form>

            <FormMessage state={deleteState} success="Removed." />
          </div>
        </details>
      ) : null}
    </article>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
