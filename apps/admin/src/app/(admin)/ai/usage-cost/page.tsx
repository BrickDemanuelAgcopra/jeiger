/**
 * AI ▸ Usage/Cost (`AI-1`, feature map §33, §40 · P84d).
 *
 * §33's last row — "Usage/cost/errors/logs; disable AI globally" — and the
 * reason P27's `/admin/ai/usage` existed for fifty-odd prompts with nothing
 * reading it.
 *
 * ## The two keys in `byUser` that are not account ids
 *
 * `byUser` is the only **bounded** slice: the costliest accounts by id, then
 * everything below the cut summed into `(other accounts)` so the column
 * reconciles against the total, and every call made with no account at all
 * under `(platform)`. On a deployment running the unattended prompts —
 * the business digest, the lead summary — `(platform)` is most of the bill.
 *
 * Both are parenthesised so they cannot collide with a uuid, and this screen
 * **must not link them as though they were accounts** (PRD §12 q596). A row
 * that looked clickable and 404ed would be the console teaching an operator
 * that an account had been deleted.
 *
 * ## Money here is smaller than a cent and the totals may not add up
 *
 * Costs are micro-units because token prices are fractions of a cent and minor
 * units are too coarse to sum without losing money to rounding. And a window
 * holding more than one currency is totalled anyway, **labelled indicative**:
 * this module holds no FX rate and will not invent one.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import { Badge, Button, Input } from '@jeiger/ui';

import { AiConsoleRules, UsageSlice, UsageTotals, money } from '@/components/ai/ai-panels';
import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { DataTable } from '@/components/table';
import { windowFrom } from '@/lib/ai-consoles';
import { can } from '@/lib/operator';
import { aiErrors, aiUsage } from '@/lib/server/ai';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Usage/Cost' };

const PATH: Route = '/ai/usage-cost';
const PLATFORM = '(platform)';
const OTHERS = '(other accounts)';

export default async function AiUsageCostPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined =>
    typeof params[name] === 'string' ? params[name] : undefined;

  const window = windowFrom({ from: pick('from'), to: pick('to') });

  const [session, report, errors, settings, flags] = await Promise.all([
    currentSession(),
    aiUsage(window),
    aiErrors(window),
    listConfig(),
    listFlags(),
  ]);

  return (
    <>
      <PageHeader
        title="Usage/Cost"
        description="What the platform spent with its model vendors, by day, by prompt, by model and by account. Metadata only — there is no field here for a prompt's text or a model's answer, and there is not meant to be one."
      />

      <Panel
        title="Window"
        description="Both bounds are UTC calendar days, because the aggregate's grain is one."
      >
        <form className="flex flex-wrap items-end gap-2" action={PATH}>
          <Input name="from" label="From" type="date" mono defaultValue={window.from} />
          <Input name="to" label="To" type="date" mono defaultValue={window.to} />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        <div className="pt-4">
          {report.ok ? <UsageTotals report={report.data} /> : <ReadNotice reason={report.reason} />}
        </div>
      </Panel>

      {report.ok ? (
        <>
          <UsageSlice
            title="By day"
            description="GET /admin/ai/usage."
            buckets={report.data.byDay}
            empty="No AI calls were recorded in this window."
          />
          <UsageSlice
            title="By prompt"
            description="Which copy is costing the money."
            buckets={report.data.byPrompt}
            empty="No AI calls were recorded in this window."
          />
          <UsageSlice
            title="By model"
            description="An unpriced model records zero cost rather than a guess."
            buckets={report.data.byModel}
            empty="No AI calls were recorded in this window."
          />
          <UsageSlice
            title="By account"
            description="Bounded: the costliest accounts, the rest summed, and everything with no account at all."
            buckets={report.data.byUser}
            empty="No AI calls were recorded in this window."
            label={accountLabel}
          />
          <p className="text-xs text-foreground-muted">
            <Key>(platform)</Key> and <Key>(other accounts)</Key> are{' '}
            <strong>not account ids</strong> and are deliberately not links. The first is every call
            made with no account in the request — every job, the indexer, and every prompt whose
            feature key is null, which on a deployment running the unattended prompts is most of
            this bill. The second is everything below the cut, summed rather than dropped so this
            column reconciles against the total above.
          </p>
        </>
      ) : null}

      <Panel
        title="Errors"
        description="GET /admin/ai/errors — prompts with at least one failed call, worst rate first."
      >
        {errors.ok ? (
          <TableScroll>
            <DataTable
              caption="Failed AI calls by prompt"
              columns={[
                { key: 'key', header: 'Prompt', mono: true },
                { key: 'calls', header: 'Calls', numeric: true },
                { key: 'errors', header: 'Errors', numeric: true },
                { key: 'rate', header: 'Rate', numeric: true },
                { key: 'cost', header: 'Cost', numeric: true },
              ]}
              empty="No AI call failed in this window."
              rows={errors.data.map((bucket) => ({
                key: bucket.key,
                cells: {
                  key: bucket.key,
                  calls: bucket.calls.toLocaleString('en'),
                  errors: bucket.errors.toLocaleString('en'),
                  rate: (
                    <Badge mono size="sm" tone={bucket.errorRate > 0.1 ? 'warning' : 'neutral'}>
                      {(bucket.errorRate * 100).toFixed(2)}%
                    </Badge>
                  ),
                  cost: money(bucket.costMicros, bucket.currency),
                },
              }))}
            />
          </TableScroll>
        ) : (
          <ReadNotice reason={errors.reason} />
        )}
        <p className="pt-3 text-xs text-foreground-muted">
          A failed call still spent tokens with the vendor where the model answered and the answer
          was unusable, so an error is a cost as well as a refusal.
        </p>
      </Panel>

      <AiConsoleRules
        console="usage-cost"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
      />

      <p className="text-xs text-foreground-muted">
        The counters outlive an erasure: <Key>ai_usage_daily</Key> is detached from the account
        rather than deleted, because the figures are the platform&rsquo;s own accounting and a bill
        that changed when somebody closed their account would not be one.{' '}
        <Key>ai.usage_retention_days</Key> above is what eventually truncates them.
      </p>
    </>
  );
}

/**
 * A bucket key, rendered.
 *
 * The two parenthesised keys are marked as what they are; an account id is
 * shown verbatim and **not** linked — the console has no per-account AI page,
 * and a row that looked clickable and 404ed would teach an operator that the
 * account had been deleted.
 */
function accountLabel(key: string): React.ReactNode {
  if (key === PLATFORM) return <span>{PLATFORM} — no account in the request</span>;
  if (key === OTHERS) return <span>{OTHERS} — everything below the cut, summed</span>;
  return key;
}
