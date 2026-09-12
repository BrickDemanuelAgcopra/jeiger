/**
 * Home Feed ▸ Masonry Rules (`HOME-7`, PDD §7, feature map §40).
 *
 * The nine rules that decide what a visitor sees on the home page, read
 * *resolved* for one region through the same service the feed itself calls.
 * "The global weight is 1" and "this region's feed is using 1" are different
 * facts, and only the second is what somebody debugging a feed is asking.
 */

import type { Metadata } from 'next';
import { Button, Input } from '@jeiger/ui';
import { MASONRY_GLOBAL_REGION } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { MasonryRulesForm } from '@/components/feed/masonry-rules-form';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import { feedRules } from '@/lib/server/feed';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Masonry Rules' };

export default async function MasonryRulesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const region = (one(params['region']) ?? MASONRY_GLOBAL_REGION).toUpperCase();
  const normalised =
    region === MASONRY_GLOBAL_REGION.toUpperCase() ? MASONRY_GLOBAL_REGION : region;

  const [session, rules] = await Promise.all([currentSession(), feedRules(normalised)]);
  const canEdit = session !== undefined && can(session, 'permission.feed.edit');

  return (
    <>
      <PageHeader
        title="Masonry Rules"
        description="PDD §7's ranking formula, the featured interleave, the freshness and proximity scales, the daily shuffle, the column ladder and the paging bounds — as one region actually resolves them."
      />

      <Panel
        title="Region"
        description="An ISO-3166-1 alpha-2 code, or empty for the platform-wide values. Five of the nine rules may differ per region; the other four may not."
      >
        <form className="flex items-end gap-3">
          <Input
            name="region"
            label="Region"
            mono
            defaultValue={normalised === MASONRY_GLOBAL_REGION ? '' : normalised}
            hint="e.g. GB. Empty is global."
            containerClassName="w-48"
          />
          <Button type="submit" variant="secondary">
            Resolve
          </Button>
        </form>
      </Panel>

      <Panel
        title={`Rules · ${normalised}`}
        description={
          rules.ok
            ? `A change is felt within ${rules.data.takesEffectWithinSeconds} seconds — cached orderings are not swept, they expire.`
            : undefined
        }
      >
        {rules.ok ? (
          canEdit ? (
            <MasonryRulesForm rules={rules.data} region={normalised} csrfField={<CsrfField />} />
          ) : (
            <>
              <output className="block pb-3 text-sm text-foreground-muted">
                You hold <span className="font-mono">permission.feed.read</span> and not{' '}
                <span className="font-mono">permission.feed.edit</span>, so the resolved values are
                shown and no editor is offered.
              </output>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-foreground-muted">Weights</dt>
                <dd className="font-mono">{JSON.stringify(rules.data.weights)}</dd>
                <dt className="text-foreground-muted">Featured ratio</dt>
                <dd className="font-mono">{rules.data.featuredRatio}</dd>
                <dt className="text-foreground-muted">Freshness half-life</dt>
                <dd className="font-mono">{rules.data.freshnessHalfLifeHours} h</dd>
                <dt className="text-foreground-muted">Proximity radius</dt>
                <dd className="font-mono">{rules.data.proximityRadiusKm} km</dd>
                <dt className="text-foreground-muted">Seed rotation</dt>
                <dd className="font-mono">{rules.data.seedRotationHours} h</dd>
                <dt className="text-foreground-muted">Columns</dt>
                <dd className="font-mono">{JSON.stringify(rules.data.columns)}</dd>
                <dt className="text-foreground-muted">Page size</dt>
                <dd className="font-mono">{rules.data.pageSize}</dd>
                <dt className="text-foreground-muted">Pool ceiling</dt>
                <dd className="font-mono">{rules.data.maxRankedItems}</dd>
                <dt className="text-foreground-muted">Order cache</dt>
                <dd className="font-mono">{rules.data.orderCacheSeconds} s</dd>
              </dl>
            </>
          )
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
