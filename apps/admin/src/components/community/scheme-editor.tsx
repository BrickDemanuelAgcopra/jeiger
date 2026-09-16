'use client';

/**
 * The cost-sharing scheme catalogue editor (feature map §12: "scheme catalog
 * CRUD, % step list", "RPS toggle per region/plan"; `CS-1`, `CS-2`).
 *
 * ## Edit, never create or delete
 *
 * The codes are PDD §8.3's five and the apportionment engine is written against
 * them, so a sixth row would be a scheme nothing can compute. What an
 * administrator decides is whether a row is **offered**, **where**, behind
 * **which capability**, under what label and in what order — which is exactly
 * the five fields here.
 *
 * ## "Per plan" is a capability, and "per region" is data
 *
 * `featureKey` names what `can()` asks — `rps.challenge` — and which plans hold
 * it is the entitlement matrix on its own console. `enabledRegions` is a list
 * an administrator types, matched against the country the server established
 * for the caller; empty offers the scheme everywhere. Neither a plan name nor a
 * country is ever written in code (ADR-053 §2).
 *
 * ## This is the write P55's acceptance criterion runs through
 *
 * Unticking **Offered** here changes what `GET /events/:eventId/cost-share/
 * schemes` returns to an organizer on `/events/new`, because
 * `SchemeCatalogService.offered` reads this row. There is no second catalogue
 * and no client-side default — which is why the consumer form renders the list
 * the API sent rather than a contracts constant.
 */

import { useActionState } from 'react';
import { Badge, Button, Input } from '@jeiger/ui';
import type { AdminCostShareScheme } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { updateSchemeAction, type SchemeWriteResult } from '@/actions/community.actions';
import { FormMessage } from '@/components/form-message';

export function SchemeRow({
  scheme,
  canEdit,
  csrfField,
}: {
  readonly scheme: AdminCostShareScheme;
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<SchemeWriteResult> | undefined,
    FormData
  >(updateSchemeAction, undefined);

  return (
    <article className="space-y-3 border-t border-border py-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-mono text-sm font-medium">{scheme.code}</h3>
          <p className="text-sm text-foreground-muted">{scheme.label}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Badge mono size="sm" tone="neutral">
            {scheme.eventType}
          </Badge>
          <Badge mono size="sm" tone={scheme.enabled ? 'success' : 'neutral'}>
            {scheme.enabled ? 'offered' : 'not offered'}
          </Badge>
          {scheme.takesPercentages ? (
            <Badge mono size="sm" tone="uv">
              percentages
            </Badge>
          ) : null}
          {scheme.hidesCostInputs ? (
            <Badge mono size="sm" tone="ember">
              hides cost inputs
            </Badge>
          ) : null}
        </div>
      </header>

      {canEdit ? (
        <form action={action} className="space-y-3">
          {csrfField}
          <input type="hidden" name="schemeId" value={scheme.id} />

          <div className="grid gap-3 sm:grid-cols-[1fr_6rem_1fr]">
            <Input name="label" label="Label" defaultValue={scheme.label} />
            <Input
              name="position"
              label="Position"
              type="number"
              min={0}
              max={100}
              defaultValue={scheme.position}
            />
            <Input
              name="featureKey"
              label="Capability"
              defaultValue={scheme.featureKey ?? ''}
              placeholder="Empty means no capability is required"
            />
          </div>

          <Input
            name="enabledRegions"
            label="Regions"
            defaultValue={scheme.enabledRegions.join(', ')}
            placeholder="Empty offers it everywhere. Otherwise: GB, DE, US"
          />

          <label className="flex items-center gap-2 text-sm">
            {/*
             * A checkbox sends nothing when unticked, which is what makes
             * "offered" the one field the action cannot read with a fallback —
             * and why it reads `=== 'on'` rather than trusting a prior value.
             */}
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={scheme.enabled}
              className="size-4 rounded border-border"
            />
            Offered
          </label>

          <Button type="submit" size="sm" variant="secondary" disabled={pending}>
            Save
          </Button>
          <FormMessage state={state} success="Saved. Organizers see this on their next form." />
        </form>
      ) : (
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="type-caption text-foreground-muted">Regions</dt>
            <dd>
              {scheme.enabledRegions.length === 0
                ? 'everywhere'
                : scheme.enabledRegions.join(', ')}
            </dd>
          </div>
          <div>
            <dt className="type-caption text-foreground-muted">Capability</dt>
            <dd className="font-mono text-xs">{scheme.featureKey ?? 'none'}</dd>
          </div>
          <div>
            <dt className="type-caption text-foreground-muted">Position</dt>
            <dd>{scheme.position}</dd>
          </div>
        </dl>
      )}
    </article>
  );
}
