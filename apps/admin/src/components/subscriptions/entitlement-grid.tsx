'use client';

/**
 * Feature map §29's entitlement matrix, as a grid (`PLAN-2`).
 *
 * ## One form, every cell, one request
 *
 * `PUT /admin/plans/:id/entitlements` is a **replace**: the whole matrix goes
 * in one body and a key that is absent is not granted. That is the API's design
 * and this form matches it exactly — an emptied cell is a revocation, not a
 * no-op, and the copy says so above the button. A per-cell save would make
 * "remove this grant" a different verb from "change it", which is how a revoked
 * capability ends up still granted.
 *
 * ## Three kinds, three shapes, one text box
 *
 * A `boolean` key stores a bare `true`, a `limit` stores `{limit}`, a `quota`
 * stores `{limit, period}`. `entitlementValueSchemaFor` is the contract that
 * decides which, and the action parses each cell against it — so a value in the
 * wrong shape is refused with the key named rather than stored and silently
 * ignored by the resolver. The placeholder per row says which shape it wants.
 *
 * A widget per kind was the alternative. It would still need a text fallback
 * for a `quota`'s two fields, and it would put the kind mapping in a second
 * place — which is exactly what `FEATURE_KEY_META` exists to prevent.
 *
 * ## The rule and the resolution are shown separately
 *
 * A granted cell is what the *plan* says. `/me/can` is what the whole `can()`
 * pipeline answers for the operator reading the screen — after the flag, geo,
 * mode, role and quota steps. They disagree routinely and both are correct, so
 * presenting the second as the plan's grant would be the most misleading thing
 * this screen could do.
 */

import { useActionState } from 'react';
import { Badge, Button, Input } from '@jeiger/ui';
import type { Decision, FeatureKey, PlanEntitlement } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { setEntitlementsAction, type MatrixWriteResult } from '@/actions/subscriptions.actions';
import { FormMessage } from '@/components/form-message';
import { TableScroll } from '@/components/panel';
import { ENTITLEMENT_KEY_NOTES } from '@/lib/entitlement-matrix';
import type { MatrixKey } from '@/lib/server/subscriptions';

/**
 * What a cell of each kind looks like, shown as the input's placeholder.
 *
 * A `boolean` cell is a bare `true`, not an object — `BooleanEntitlementSchema`
 * is `z.boolean()`. That is the shape somebody gets wrong first, and a
 * placeholder is cheaper than a refusal they have to read.
 */
const TEMPLATE: Readonly<Record<string, string>> = {
  boolean: 'true',
  limit: '{"limit":5}',
  quota: '{"limit":5,"period":"month"}',
};

export function EntitlementGrid({
  planId,
  planName,
  keys,
  entitlements,
  decisions,
  canEdit,
  csrfField,
}: {
  readonly planId: string;
  readonly planName: string;
  /** The keys this plan's audience may grant, from `FEATURE_KEY_META`. */
  readonly keys: readonly MatrixKey[];
  readonly entitlements: readonly PlanEntitlement[];
  /** `/me/can` for the operator, when it could be read. */
  readonly decisions: Partial<Record<FeatureKey, Decision>> | undefined;
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<MatrixWriteResult> | undefined,
    FormData
  >(setEntitlementsAction, undefined);

  const granted = new Map(entitlements.map((row) => [row.featureKey, row.value]));

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="planId" value={planId} />

      <TableScroll>
        <table className="w-full text-sm">
          <caption className="sr-only">
            {`Entitlement matrix for ${planName}: one row per feature key this audience may be granted, its stored value, and how can() resolves it for you.`}
          </caption>
          <thead>
            <tr className="text-left text-foreground-muted">
              <th scope="col" className="py-2 pr-4 font-medium">
                Feature key
              </th>
              <th scope="col" className="py-2 pr-4 font-medium">
                Kind
              </th>
              <th scope="col" className="py-2 pr-4 font-medium">
                Value in this plan
              </th>
              <th scope="col" className="py-2 font-medium">
                can() for you
              </th>
            </tr>
          </thead>
          <tbody>
            {keys.map((entry) => {
              const value = granted.get(entry.key);
              const decision = decisions?.[entry.key];

              return (
                <tr key={entry.key} className="border-t border-border align-top">
                  <th scope="row" className="py-2 pr-4 text-left font-mono text-xs font-normal">
                    {entry.key}
                    {ENTITLEMENT_KEY_NOTES[entry.key] === undefined ? null : (
                      <span className="mt-1 block max-w-xs font-sans text-foreground-muted">
                        {ENTITLEMENT_KEY_NOTES[entry.key]}
                      </span>
                    )}
                  </th>
                  <td className="py-2 pr-4">
                    <Badge mono size="sm">
                      {entry.kind}
                    </Badge>
                  </td>
                  <td className="py-2 pr-4">
                    {canEdit ? (
                      <Input
                        name={`cell:${entry.key}`}
                        /*
                         * `aria-label` rather than a visible label: the row
                         * header already names the key, and repeating it above
                         * every one of fifty inputs would be fifty redundant
                         * announcements. `Input` has no visually-hidden label
                         * mode, and adding one to the design system for one
                         * screen would be the wrong place to put it.
                         */
                        aria-label={`Value for ${entry.key}`}
                        mono
                        defaultValue={value === undefined ? '' : JSON.stringify(value)}
                        placeholder={`empty = not granted · e.g. ${TEMPLATE[entry.kind] ?? ''}`}
                        containerClassName="min-w-64"
                      />
                    ) : (
                      <span className="font-mono text-xs">
                        {value === undefined ? (
                          <span className="text-foreground-subtle">not granted</span>
                        ) : (
                          JSON.stringify(value)
                        )}
                      </span>
                    )}
                  </td>
                  <td className="py-2">
                    {decision === undefined ? (
                      <span className="text-xs text-foreground-subtle">—</span>
                    ) : decision.allowed ? (
                      <Badge mono size="sm" tone="success">
                        allowed
                      </Badge>
                    ) : (
                      <Badge mono size="sm" tone="neutral">
                        {`denied · ${decision.reason}`}
                      </Badge>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableScroll>

      {canEdit ? (
        <div className="space-y-2">
          <p className="text-xs text-foreground-muted">
            This saves the whole matrix. A cell left empty is <strong>not granted</strong> — the API
            replaces rather than patches, so emptying a box revokes the capability for every
            subscriber on this plan.
          </p>
          <p className="text-xs text-foreground-muted">
            They feel it within <span className="font-mono">entitlement.cache_ttl_seconds</span> —
            at most sixty seconds, and not sooner. A matrix edit deliberately invalidates{' '}
            <strong>nothing</strong>: enumerating a popular plan&rsquo;s subscribers would be one
            cache delete per account inside this request. A subscription change is the asymmetric
            case and does take effect at once, because somebody has just paid for it.
          </p>
          <Button type="submit" loading={pending}>
            Save matrix
          </Button>
          <FormMessage
            state={state}
            success={
              state?.ok === true
                ? `Saved — ${state.data.granted} capabilit${state.data.granted === 1 ? 'y' : 'ies'} granted. Subscribers' cached matrices lapse rather than being swept.`
                : undefined
            }
          />
        </div>
      ) : null}
    </form>
  );
}
