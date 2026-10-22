/**
 * One experiment (TASK-105d · `FLAG-1`; ADR-160): its definition, its
 * results per arm, the transitions its state allows, an edit of what may
 * still change, and the **who-is-in lookup** — a GET form asking the API
 * which arm a person would get (or which gate keeps them out) for the place
 * and platform a request of theirs would carry.
 *
 * Results are counts and a rate per arm, **no significance test** (PRD §12
 * q1077); an arm nobody was shown has no rate, drawn as a dash, never 0%.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Button, Input, Select } from '@jeiger/ui';
import { FLAG_PLATFORMS } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { Facts, Key, json } from '@/components/dating/rule-panels';
import { ExperimentControls } from '@/components/experiments/experiment-controls';
import { ExperimentForm } from '@/components/experiments/experiment-form';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  EXCLUSION_LABELS,
  EXPERIMENTS_PATH,
  EXPERIMENT_OUTCOME_COPY,
  assignmentQueryOf,
  bpsText,
  editableFieldsFor,
  experimentOutcomeOf,
  experimentPath,
  rateText,
} from '@/lib/experiment-consoles';
import { can } from '@/lib/operator';
import { experimentResults, explainAssignment, getExperiment } from '@/lib/server/experiments';
import { currentSession } from '@/lib/server/roles';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly key: string }>;
}): Promise<Metadata> {
  return { title: decodeURIComponent((await params).key) };
}

export default async function ExperimentPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly key: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const key = decodeURIComponent((await params).key);
  const query = await searchParams;
  const outcome = experimentOutcomeOf(query['done']);
  const lookup = assignmentQueryOf(query);

  const [session, experiment, results, explanation] = await Promise.all([
    currentSession(),
    getExperiment(key),
    experimentResults(key),
    lookup.kind === 'query' ? explainAssignment(key, lookup.query) : Promise.resolve(undefined),
  ]);
  const canEdit = can(session, 'permission.flag.edit');

  if (!experiment.ok) {
    return (
      <>
        <PageHeader title={key} />
        {experiment.reason === 'not_found' ? (
          <EmptyNotice>
            No experiment is called <Key>{key}</Key>.{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={EXPERIMENTS_PATH as Route}
            >
              Back to Experiments
            </Link>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={experiment.reason} />
        )}
      </>
    );
  }
  const current = experiment.data;
  const pick = (name: string): string | undefined =>
    typeof query[name] === 'string' ? query[name] : undefined;

  return (
    <>
      <PageHeader
        title={current.key}
        description={`${current.name} — on ${current.surface}, inside the ${current.flag} flag.`}
      />

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {EXPERIMENT_OUTCOME_COPY[outcome]}
        </output>
      )}

      <Panel title="Definition">
        <Facts
          items={[
            ['State', current.state],
            ['Surface', current.surface],
            ['Flag', current.flag],
            ['Control', current.control],
            [
              'Arms',
              current.variants
                .map((variant) => `${variant.key} ${bpsText(variant.weightBps)}`)
                .join(' · '),
            ],
            ['Traffic', `${current.trafficPct}% of the flag's audience`],
            ['Goal', current.goal ?? 'none — exposures only'],
            [
              'Audience',
              Object.keys(current.audience).length === 0
                ? 'everyone the flag admits'
                : json(current.audience),
            ],
            ['Winner', current.winner ?? '—'],
            ['Started', current.startedAt ?? 'not started'],
            ['Ended', current.endedAt ?? '—'],
            ['Description', current.description ?? '—'],
          ]}
        />
      </Panel>

      <Panel
        title="Results"
        description="Per arm: the people shown it, and of them those who converted after their first exposure. No significance test is computed (PRD §12 q1077)."
      >
        {results.ok ? (
          <div className="space-y-2">
            {current.state === 'paused' ? (
              <p className="text-sm text-warning">
                Paused: everyone sees the status quo and nothing is being recorded.
              </p>
            ) : null}
            <DataTable
              caption="Results per arm"
              columns={[
                { key: 'variant', header: 'Arm', mono: true },
                { key: 'share', header: 'Share', numeric: true },
                { key: 'exposed', header: 'Exposed', numeric: true },
                { key: 'converted', header: 'Converted', numeric: true },
                { key: 'rate', header: 'Rate', numeric: true },
              ]}
              rows={results.data.variants.map((variant) => ({
                key: variant.variant,
                cells: {
                  variant:
                    variant.variant === results.data.control
                      ? `${variant.variant} (control)`
                      : variant.variant,
                  share: bpsText(variant.weightBps),
                  exposed: variant.exposed,
                  converted: results.data.goal === null ? '—' : variant.converted,
                  rate: results.data.goal === null ? '—' : rateText(variant.conversionRate),
                },
              }))}
              empty="This experiment has no arms."
            />
          </div>
        ) : (
          <ReadNotice reason={results.reason} />
        )}
      </Panel>

      <Panel title="Lifecycle" description="draft → running ⇄ paused → concluded.">
        {canEdit ? (
          <ExperimentControls experiment={current} csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Starting, pausing or concluding an experiment needs <Key>permission.flag.edit</Key>,
            which you do not hold.
          </output>
        )}
      </Panel>

      {canEdit && editableFieldsFor(current.state).definition ? (
        <Panel
          title="Edit"
          description={
            editableFieldsFor(current.state).arms
              ? 'A draft may change anything.'
              : 'Running or paused: the name, description, audience and traffic may change; the arms and goal may not.'
          }
        >
          <ExperimentForm key={current.state} experiment={current} csrfField={<CsrfField />} />
        </Panel>
      ) : null}

      <Panel
        title="Who is in"
        description="Which arm a person would get — or which gate keeps them out — for the place and platform a request of theirs would carry. Looking does not count as an exposure."
      >
        <form
          method="get"
          action={experimentPath(current.key)}
          className="flex flex-wrap items-end gap-3"
          aria-label="Who is in"
        >
          <Input
            id="lookup-user"
            name="userId"
            label="Account id"
            mono
            required
            containerClassName="min-w-80"
            defaultValue={pick('userId')}
          />
          <Input
            id="lookup-country"
            name="country"
            label="Country"
            mono
            maxLength={2}
            containerClassName="w-28"
            defaultValue={pick('country')}
          />
          <Input
            id="lookup-city"
            name="city"
            label="City"
            containerClassName="w-40"
            defaultValue={pick('city')}
          />
          <Select
            id="lookup-platform"
            name="platform"
            label="Platform"
            defaultValue={pick('platform') ?? ''}
            options={[
              { value: '', label: 'any' },
              ...FLAG_PLATFORMS.map((value) => ({ value, label: value })),
            ]}
          />
          <Button type="submit" size="sm" variant="secondary">
            Look up
          </Button>
        </form>

        <div className="mt-3" data-testid="assignment-answer">
          {lookup.kind === 'invalid' ? (
            <p role="alert" className="text-sm text-danger">
              {lookup.message}
            </p>
          ) : explanation === undefined ? null : explanation.ok ? (
            <div className="space-y-2 text-sm">
              <p>
                {explanation.data.variant === null ? (
                  <>In no arm. {EXCLUSION_LABELS[explanation.data.excludedBy ?? 'not_running']}</>
                ) : (
                  <>
                    In the <span className="font-mono">{explanation.data.variant}</span> arm.
                  </>
                )}
              </p>
              <p className="text-foreground-muted">
                {explanation.data.exposure === null
                  ? 'Never shown an arm of this experiment.'
                  : `Shown ${explanation.data.exposure.variant} first at ${explanation.data.exposure.firstExposedAt}, last at ${explanation.data.exposure.lastExposedAt}; ${
                      explanation.data.exposure.convertedAt === null
                        ? 'not converted.'
                        : `converted at ${explanation.data.exposure.convertedAt}.`
                    }`}
              </p>
            </div>
          ) : (
            <ReadNotice reason={explanation.reason} />
          )}
        </div>
      </Panel>
    </>
  );
}
