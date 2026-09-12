/**
 * Subscriptions ▸ Entitlements (`PLAN-2`, feature map §29, §40).
 *
 * Feature map §29's matrix for one plan, and this task's third acceptance
 * criterion: change a cell here and `can()` answers differently.
 *
 * ## The `can()` column is about the operator, and the screen says so
 *
 * `/me/can` is authenticated and resolves for its caller — there is no "resolve
 * as this subscriber" route, and inventing one would mean a console that can
 * impersonate an account's entitlements without impersonating the account. So
 * the column is honest about whose answer it is: an internal operator, on their
 * own plans, after all six pipeline steps. It is there to show that the
 * pipeline runs and that the matrix is one of its inputs, not to predict a
 * subscriber's experience.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import type { FeatureAudience } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { EntitlementGrid } from '@/components/subscriptions/entitlement-grid';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import {
  canFor,
  keysForAudience,
  listPlans,
  planWithMatrix,
  MAX_CAN_KEYS,
} from '@/lib/server/subscriptions';

export const metadata: Metadata = { title: 'Entitlements' };

export default async function EntitlementsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const planId = one(params['planId']);

  const [session, plans, matrix] = await Promise.all([
    currentSession(),
    listPlans(),
    planId === undefined ? Promise.resolve(undefined) : planWithMatrix(planId),
  ]);

  const canEdit = session !== undefined && can(session, 'permission.plan.edit');

  const audience: FeatureAudience | undefined =
    matrix?.ok === true ? matrix.data.plan.audience : undefined;
  const keys = audience === undefined ? [] : keysForAudience(audience);

  /*
   * `/me/can` caps at fifty keys per request and refuses more rather than
   * truncating. Every audience is comfortably under that today; slicing here
   * rather than sending the lot means a future audience that is not still
   * renders its grid, with the column simply absent past the cap.
   */
  const decisions =
    keys.length === 0
      ? undefined
      : await canFor(keys.slice(0, MAX_CAN_KEYS).map((entry) => entry.key));

  return (
    <>
      <PageHeader
        title="Entitlements"
        description="Feature map §29's matrix: which capabilities a plan grants, and in what shape. Step 4 of the can() pipeline reads exactly these rows."
      />

      <Panel title="Plan" description="Pick the plan whose matrix to edit.">
        {plans.ok ? (
          plans.data.length === 0 ? (
            <EmptyNotice>No plans exist. Create one under Subscriptions ▸ Plans first.</EmptyNotice>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {plans.data.map((plan) => (
                <li key={plan.id}>
                  <Link
                    href={`/subscriptions/entitlements?planId=${plan.id}` as Route}
                    aria-current={plan.id === planId ? 'page' : undefined}
                    className={`flex items-center justify-between gap-2 rounded-card border p-3 hover:bg-surface-muted ${
                      plan.id === planId ? 'border-border-strong bg-surface-muted' : 'border-border'
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block font-medium">{plan.name}</span>
                      <span className="block font-mono text-xs text-foreground-subtle">
                        {plan.slug}
                      </span>
                    </span>
                    <Badge mono size="sm">
                      {plan.audience}
                    </Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )
        ) : (
          <ReadNotice reason={plans.reason} />
        )}
      </Panel>

      {matrix === undefined ? (
        <Panel title="Matrix">
          <EmptyNotice>Pick a plan above.</EmptyNotice>
        </Panel>
      ) : matrix.ok ? (
        <Panel
          title={`${matrix.data.plan.name} · ${matrix.data.plan.audience}`}
          description="Only the keys this audience may be granted are listed — FEATURE_KEY_META decides, and offering the rest would be offering a grant the resolver ignores."
          actions={<Badge mono size="sm">{`${matrix.data.entitlements.length} granted`}</Badge>}
        >
          <EntitlementGrid
            planId={matrix.data.plan.id}
            planName={matrix.data.plan.name}
            keys={keys}
            entitlements={matrix.data.entitlements}
            decisions={decisions?.ok === true ? decisions.data.decisions : undefined}
            canEdit={canEdit}
            csrfField={<CsrfField />}
          />
        </Panel>
      ) : (
        <Panel title="Matrix">
          <ReadNotice reason={matrix.reason} />
        </Panel>
      )}

      <Panel title="What the last column is, and is not">
        <p className="text-sm text-foreground-muted">
          It is <span className="font-mono">GET /me/can</span> — the whole PDD §6 pipeline (flag,
          geo, mode, entitlement, role, quota) resolved for <strong>you</strong>, the operator
          reading this page, on the plans <em>your</em> account holds. It is not a prediction of
          what a subscriber to this plan will see, and there is no route that would be: resolving as
          somebody else would mean reading their entitlements without impersonating them. It is here
          because it is the honest way to show that the matrix is an input to a pipeline rather than
          the answer itself.
        </p>
        <p className="pt-2 text-sm text-foreground-muted">
          It also lags a save by up to{' '}
          <span className="font-mono">entitlement.cache_ttl_seconds</span>. A matrix edit does not
          invalidate any subscriber&rsquo;s cached matrix — including your own — so reload after
          that long rather than concluding the write did not land.
        </p>
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
