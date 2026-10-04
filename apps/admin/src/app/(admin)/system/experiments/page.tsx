/**
 * System ▸ Experiments — the experiment manager (TASK-105d · `FLAG-1`;
 * feature map §37 row 3, §40; ADR-160). Replaces the placeholder P31 was
 * asked for.
 *
 * - **Surfaces** — the closed catalogue an experiment runs on (a surface is
 *   code: the place that reads an arm, the flag whose audience it runs inside,
 *   its variants and the goals it can count), and which experiment holds each.
 * - **Experiments** — every run, newest first, each opening its own page
 *   (results, transitions, the who-is-in lookup).
 * - **New draft** — for a `permission.flag.edit` holder; everybody else reads
 *   a sentence naming the key.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import { EXPERIMENT_SURFACES } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { Key } from '@/components/dating/rule-panels';
import { ExperimentForm } from '@/components/experiments/experiment-form';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  EXPERIMENT_OUTCOME_COPY,
  experimentOutcomeOf,
  experimentPath,
  liveExperimentOn,
} from '@/lib/experiment-consoles';
import { can } from '@/lib/operator';
import { listExperiments } from '@/lib/server/experiments';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Experiments' };

export default async function ExperimentsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const outcome = experimentOutcomeOf((await searchParams)['done']);
  const [session, experiments] = await Promise.all([currentSession(), listExperiments()]);
  const canEdit = can(session, 'permission.flag.edit');

  return (
    <>
      <PageHeader
        title="Experiments"
        description="A/B tests on the surfaces the apps know how to draw. An experiment never widens its surface's flag: someone the flag keeps out is in no arm and sees the status quo. Assignment is deterministic — the same person always lands in the same arm."
      />

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {EXPERIMENT_OUTCOME_COPY[outcome]}
        </output>
      )}

      <Panel
        title="Surfaces"
        description="Where an arm is drawn. Each holds at most one running or paused experiment; the first variant is the status quo and the control."
      >
        <DataTable
          caption="Experiment surfaces"
          columns={[
            { key: 'surface', header: 'Surface', mono: true },
            { key: 'flag', header: 'Inside flag', mono: true },
            { key: 'variants', header: 'Variants', mono: true },
            { key: 'goals', header: 'Can count', mono: true },
            { key: 'live', header: 'Held by' },
          ]}
          rows={EXPERIMENT_SURFACES.map((definition) => {
            const live = experiments.ok
              ? liveExperimentOn(experiments.data, definition.key)
              : undefined;
            return {
              key: definition.key,
              cells: {
                surface: definition.key,
                flag: definition.flag,
                variants: definition.variants.join(' · '),
                goals: definition.goals.join(', '),
                live: !experiments.ok ? (
                  '—'
                ) : live === undefined ? (
                  'free'
                ) : (
                  <Link
                    className="font-mono text-link underline underline-offset-2"
                    href={experimentPath(live.key) as Route}
                  >
                    {live.key} ({live.state})
                  </Link>
                ),
              },
            };
          })}
          empty="No surface is catalogued."
        />
      </Panel>

      <Panel title="Experiments" description="Newest first. GET /admin/experiments.">
        {experiments.ok ? (
          <DataTable
            caption="Experiments, newest first"
            columns={[
              { key: 'key', header: 'Experiment' },
              { key: 'surface', header: 'Surface', mono: true },
              { key: 'state', header: 'State' },
              { key: 'traffic', header: 'Traffic', numeric: true },
              { key: 'goal', header: 'Goal', mono: true },
              { key: 'dates', header: 'Ran', mono: true },
            ]}
            rows={experiments.data.map((experiment) => ({
              key: experiment.key,
              cells: {
                key: (
                  <Link
                    className="text-link underline underline-offset-2"
                    href={experimentPath(experiment.key) as Route}
                  >
                    <span className="font-mono">{experiment.key}</span> — {experiment.name}
                  </Link>
                ),
                surface: experiment.surface,
                state: (
                  <Badge
                    size="sm"
                    mono
                    tone={
                      experiment.state === 'running'
                        ? 'success'
                        : experiment.state === 'paused'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {experiment.state}
                  </Badge>
                ),
                traffic: `${experiment.trafficPct}%`,
                goal: experiment.goal ?? 'none',
                dates:
                  experiment.startedAt === null
                    ? 'not started'
                    : `${experiment.startedAt} → ${experiment.endedAt ?? 'now'}`,
              },
            }))}
            empty="No experiment has been created. Write a draft below."
          />
        ) : (
          <ReadNotice reason={experiments.reason} />
        )}
      </Panel>

      <Panel
        title="New draft"
        description="Nobody is assigned until it starts, and its arms and goal can change until then."
      >
        {canEdit ? (
          <ExperimentForm csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Creating or changing an experiment needs <Key>permission.flag.edit</Key>, which you do
            not hold.
          </output>
        )}
      </Panel>
    </>
  );
}
