'use client';

/**
 * The nine masonry rules, as one form (`HOME-7`, PDD §7).
 *
 * ## The five weights are shown as a group because they are one value
 *
 * `feed.masonry_weights` is a single `config` row and `ConfigStore.set`
 * replaces it, so all five are always posted. Splitting them into five fields
 * an operator could leave blank would mean a saved form that zeroes four terms
 * nobody touched — and a zeroed `freshness` is a feed that quietly stops
 * showing new products.
 *
 * ## Four fields disappear when a region is chosen
 *
 * `columns`, `pageSize`, `maxRankedItems` and `orderCacheSeconds` are
 * platform-wide, and the API answers a 400 rather than writing them globally
 * from a regional request. Removing them from the form is the honest rendering
 * of that; the action re-checks, because a control that is not drawn is not a
 * control that cannot be posted.
 *
 * The region is a page-level choice rather than a field: changing it reloads
 * the resolved values, and a form whose "region" select did not change what the
 * inputs show would be a form that saved one region's numbers into another.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';
import { MASONRY_GLOBAL_REGION, type FeedRules } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { setFeedRulesAction, type FeedRulesWriteResult } from '@/actions/feed.actions';
import { FormMessage } from '@/components/form-message';

export function MasonryRulesForm({
  rules,
  region,
  csrfField,
}: {
  readonly rules: FeedRules;
  /** The region these values were resolved for; `global` for the platform. */
  readonly region: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<FeedRulesWriteResult> | undefined,
    FormData
  >(setFeedRulesAction, undefined);

  const scoped = region !== MASONRY_GLOBAL_REGION;

  return (
    <form action={action} className="space-y-4">
      {csrfField}
      <input type="hidden" name="region" value={region} />

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">
          Ranking weights
          <span className="ml-2 text-xs font-normal text-foreground-muted">
            PDD §7&rsquo;s five terms. Saved as one value — all five are written together.
          </span>
        </legend>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Input
            name="weightFeatured"
            label="Featured"
            type="number"
            step="any"
            min={0}
            max={100}
            mono
            required
            defaultValue={rules.weights.featured}
            error={fieldError(state, 'weights.featured')}
          />
          <Input
            name="weightFreshness"
            label="Freshness"
            type="number"
            step="any"
            min={0}
            max={100}
            mono
            required
            defaultValue={rules.weights.freshness}
            error={fieldError(state, 'weights.freshness')}
          />
          <Input
            name="weightProximity"
            label="Proximity"
            type="number"
            step="any"
            min={0}
            max={100}
            mono
            required
            defaultValue={rules.weights.proximity}
            error={fieldError(state, 'weights.proximity')}
          />
          <Input
            name="weightImageQuality"
            label="Image quality"
            type="number"
            step="any"
            min={0}
            max={100}
            mono
            required
            defaultValue={rules.weights.imageQuality}
            error={fieldError(state, 'weights.imageQuality')}
          />
          <Input
            name="weightEngagement"
            label="Engagement"
            type="number"
            step="any"
            min={0}
            max={100}
            mono
            required
            defaultValue={rules.weights.engagement}
            error={fieldError(state, 'weights.engagement')}
          />
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">
          Shape of the feed
          <span className="ml-2 text-xs font-normal text-foreground-muted">
            Regional. These four may differ per country.
          </span>
        </legend>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input
            name="featuredRatio"
            label="Featured ratio"
            type="number"
            min={1}
            mono
            required
            defaultValue={rules.featuredRatio}
            hint="One featured card in every N."
            error={fieldError(state, 'featuredRatio')}
          />
          <Input
            name="freshnessHalfLifeHours"
            label="Freshness half-life"
            type="number"
            min={1}
            mono
            required
            defaultValue={rules.freshnessHalfLifeHours}
            hint="Hours."
            error={fieldError(state, 'freshnessHalfLifeHours')}
          />
          <Input
            name="proximityRadiusKm"
            label="Proximity radius"
            type="number"
            step="any"
            min={0.1}
            mono
            required
            defaultValue={rules.proximityRadiusKm}
            hint="Kilometres. Beyond it, a product does not enter the pool."
            error={fieldError(state, 'proximityRadiusKm')}
          />
          <Input
            name="seedRotationHours"
            label="Seed rotation"
            type="number"
            min={1}
            max={8760}
            mono
            required
            defaultValue={rules.seedRotationHours}
            hint="How often the per-region shuffle changes. PDD §7 says daily."
            error={fieldError(state, 'seedRotationHours')}
          />
        </div>
      </fieldset>

      {scoped ? (
        <p className="text-xs text-foreground-muted">
          The column ladder, the page size, the pool ceiling and the order-cache TTL are
          platform-wide and are not shown here. Editing them from a regional view would be a 400 —
          and a silent global write from a regional form is the failure that refusal exists to
          prevent. Switch to <span className="font-mono">global</span> to change them.
        </p>
      ) : (
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">
            Platform-wide
            <span className="ml-2 text-xs font-normal text-foreground-muted">
              One value for every region. A layout ladder and a page size are contracts with every
              client.
            </span>
          </legend>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Input
              name="columnsSm"
              label="Columns sm"
              type="number"
              min={1}
              mono
              required
              defaultValue={rules.columns.sm}
              error={fieldError(state, 'columns.sm')}
            />
            <Input
              name="columnsMd"
              label="md"
              type="number"
              min={1}
              mono
              required
              defaultValue={rules.columns.md}
              error={fieldError(state, 'columns.md')}
            />
            <Input
              name="columnsLg"
              label="lg"
              type="number"
              min={1}
              mono
              required
              defaultValue={rules.columns.lg}
              error={fieldError(state, 'columns.lg')}
            />
            <Input
              name="columnsXl"
              label="xl"
              type="number"
              min={1}
              mono
              required
              defaultValue={rules.columns.xl}
              error={fieldError(state, 'columns.xl')}
            />
            <Input
              name="colMinPx"
              label="Min column px"
              type="number"
              min={1}
              mono
              required
              defaultValue={rules.columns.colMinPx}
              error={fieldError(state, 'columns.colMinPx')}
            />
            <Input
              name="gapPx"
              label="Gap px"
              type="number"
              min={0}
              mono
              required
              defaultValue={rules.columns.gapPx}
              error={fieldError(state, 'columns.gapPx')}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Input
              name="pageSize"
              label="Page size"
              type="number"
              min={1}
              mono
              required
              defaultValue={rules.pageSize}
              error={fieldError(state, 'pageSize')}
            />
            <Input
              name="maxRankedItems"
              label="Pool ceiling"
              type="number"
              min={1}
              mono
              required
              defaultValue={rules.maxRankedItems}
              hint="How many candidates are ranked. Beyond it, newest wins."
              error={fieldError(state, 'maxRankedItems')}
            />
            <Input
              name="orderCacheSeconds"
              label="Order cache"
              type="number"
              min={1}
              mono
              required
              defaultValue={rules.orderCacheSeconds}
              hint="Seconds. Also how long a change here takes to be felt."
              error={fieldError(state, 'orderCacheSeconds')}
            />
          </div>
        </fieldset>
      )}

      <Button type="submit" loading={pending}>
        Save rules
      </Button>

      <FormMessage
        state={state}
        success={
          state?.ok === true
            ? `Saved for ${state.data.region}. Cached orderings are not swept — they expire, so this is felt within ${state.data.takesEffectWithinSeconds} seconds.`
            : undefined
        }
      />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
