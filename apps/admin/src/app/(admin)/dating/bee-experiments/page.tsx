/**
 * Dating ▸ Bee/Experiments (TASK-105d · `DATE-7`, `FLAG-1`; feature map §15
 * "AI assistant console, questionnaire CMS, cohort manager, geo flag", §37
 * row 3; ADR-161 §4). Replaces TASK-105's placeholder.
 *
 * - **Readiness** — one sentence naming the first missing piece in fix order
 *   (flag, invite list, experiment, questionnaire), the P104c rule.
 * - **Assistant console** — `GET /admin/dating/bee`, read-only: who the pilot
 *   admits, what Bee runs, what it has done (counts, never people). Each part
 *   names where it is edited.
 * - **Experiments on Dating** — every run on the three Dating surfaces, opened
 *   at System ▸ Experiments where they are managed.
 * - **Cohort manager** — `bee_pilot`'s invite list and countries
 *   (`permission.flag.edit` to change).
 * - **Questionnaire** — counts here, the CMS on its own page
 *   (`permission.catalog.*`).
 * - The `bee.*` rows through the one config editor, the flag read-only.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { BeeCountriesForm, BeeInviteForm, BeeUninviteForm } from '@/components/bee/cohort-forms';
import { CsrfField } from '@/components/csrf-field';
import { EditorLink, Facts, FlagStates, Key, RuleSettings } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { BEE_QUESTIONS_PATH, beeReadiness } from '@/lib/bee-consoles';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import { EXPERIMENTS_PATH, experimentPath } from '@/lib/experiment-consoles';
import { can } from '@/lib/operator';
import { beeCohort, beeOverview } from '@/lib/server/bee';
import { listConfig } from '@/lib/server/config';
import { listExperiments } from '@/lib/server/experiments';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Bee/Experiments' };

export default async function BeeExperimentsPage(): Promise<React.JSX.Element> {
  const [session, overview, cohort, experiments, settings, flags] = await Promise.all([
    currentSession(),
    beeOverview(),
    beeCohort(),
    listExperiments(),
    listConfig(),
    listFlags(),
  ]);
  const canEditCohort = can(session, 'permission.flag.edit');
  const readiness = overview.ok
    ? beeReadiness(overview.data, experiments.ok ? experiments.data : undefined)
    : undefined;

  return (
    <>
      <PageHeader
        title="Bee/Experiments"
        description="Dates powered by Bee: an invite-only pilot where a questionnaire replaces swiping and Bee proposes people. Who is in is bee_pilot's invite list and countries, split by the bee_pilot experiment between the People deck and Bee."
      />

      <Panel title="Readiness">
        {readiness === undefined ? (
          <ReadNotice reason={overview.ok ? 'unavailable' : overview.reason} />
        ) : (
          <output
            data-testid="bee-readiness"
            className={`block text-sm ${readiness.ready ? 'text-success' : 'text-warning'}`}
          >
            {readiness.sentence}
          </output>
        )}
      </Panel>

      <Panel title="Assistant console" description="GET /admin/dating/bee — counts, never people.">
        {overview.ok ? (
          <div className="space-y-4">
            <Facts
              items={[
                ['bee_pilot flag', overview.data.flag.state],
                ['Invited', String(overview.data.flag.cohortSize)],
                [
                  'Countries',
                  overview.data.flag.countries.length === 0
                    ? 'any (no restriction)'
                    : overview.data.flag.countries.join(', '),
                ],
                ['Who is in — edited at', overview.data.flag.editedAt],
                [
                  'Experiment surface',
                  `${overview.data.experiment.surface} (the ${overview.data.experiment.arm} arm is Bee)`,
                ],
                ['AI', overview.data.ai.enabled ? 'enabled' : 'off'],
                [
                  'A model can answer',
                  overview.data.ai.chatAvailable ? 'yes' : 'no — Bee proposes by the answers alone',
                ],
                ['Prompt', overview.data.ai.promptKey],
                ['Prompt — edited at', overview.data.ai.editedAt],
                ['Proposals a day', String(overview.data.rules.dailyProposals)],
                ['Shortlist size', String(overview.data.rules.shortlistSize)],
                [
                  'A proposal expires after (hours)',
                  String(overview.data.rules.proposalExpiryHours),
                ],
                ['Model time limit (ms)', String(overview.data.rules.aiTimeoutMs)],
                ['Rules — edited at', overview.data.rules.editedAt],
              ]}
            />
            <DataTable
              caption="What Bee has done"
              columns={[
                { key: 'what', header: 'Count' },
                { key: 'value', header: 'Value', numeric: true },
              ]}
              rows={[
                ['People who answered', overview.data.answered],
                ['Proposals open', overview.data.proposals.open],
                ['Proposals matched', overview.data.proposals.matched],
                ['Proposals declined', overview.data.proposals.declined],
                ['Proposals expired', overview.data.proposals.expired],
                ['Chosen by the model', overview.data.proposals.byModel],
                ['Chosen by the answers', overview.data.proposals.byAnswers],
              ].map(([what, value]) => ({
                key: String(what),
                cells: { what, value },
              }))}
              empty="No counts."
            />
            <p className="text-sm">
              The prompt is written at{' '}
              <EditorLink
                href={`/ai/models-prompts/${encodeURIComponent(overview.data.ai.promptKey)}`}
              >
                AI ▸ Models &amp; Prompts
              </EditorLink>
              ; the experiment at{' '}
              <EditorLink href={EXPERIMENTS_PATH}>System ▸ Experiments</EditorLink>.
            </p>
          </div>
        ) : (
          <ReadNotice reason={overview.reason} />
        )}
      </Panel>

      <Panel
        title="Experiments on Dating"
        description="Every run on bee_pilot, suggest_a_date and liked_you_layout. Managed at System ▸ Experiments."
      >
        {experiments.ok ? (
          <DataTable
            caption="Experiments on the Dating surfaces"
            columns={[
              { key: 'key', header: 'Experiment' },
              { key: 'surface', header: 'Surface', mono: true },
              { key: 'state', header: 'State' },
              { key: 'arms', header: 'Arms', mono: true },
            ]}
            rows={experiments.data.map((experiment) => ({
              key: experiment.key,
              cells: {
                key: (
                  <Link
                    className="font-mono text-link underline underline-offset-2"
                    href={experimentPath(experiment.key) as Route}
                  >
                    {experiment.key}
                  </Link>
                ),
                surface: experiment.surface,
                state: (
                  <Badge
                    size="sm"
                    mono
                    tone={experiment.state === 'running' ? 'success' : 'neutral'}
                  >
                    {experiment.state}
                  </Badge>
                ),
                arms: experiment.variants
                  .map((variant) => `${variant.key} ${variant.weightBps / 100}%`)
                  .join(' · '),
              },
            }))}
            empty="No experiment has been created on a Dating surface."
          />
        ) : (
          <ReadNotice reason={experiments.reason} />
        )}
      </Panel>

      <Panel
        title="Cohort"
        description="bee_pilot's invite list and countries. Whether each invited person is then offered Bee is the experiment's arm."
      >
        {cohort.ok ? (
          <div className="space-y-4">
            {cohort.data.state === 'beta' ? null : (
              <p className="text-sm text-warning" data-testid="bee-cohort-state">
                bee_pilot is <Key>{cohort.data.state}</Key>, so this list admits nobody by itself —
                {cohort.data.state === 'disabled'
                  ? ' nobody is in the pilot.'
                  : ' the flag admits people without it.'}{' '}
                The invite list is the audience only while the flag is <Key>beta</Key> (
                <EditorLink href="/system/feature-flags">System ▸ Feature Flags</EditorLink>).
              </p>
            )}
            {canEditCohort ? (
              <BeeCountriesForm csrfField={<CsrfField />} countries={cohort.data.countries} />
            ) : (
              <p className="text-sm">
                Countries:{' '}
                {cohort.data.countries.length === 0
                  ? 'any (no restriction)'
                  : cohort.data.countries.join(', ')}
              </p>
            )}
            <DataTable
              caption={`Invited (${cohort.data.members.length} of at most ${cohort.data.max})`}
              columns={[
                { key: 'name', header: 'Name' },
                { key: 'id', header: 'Account', mono: true },
                { key: 'remove', header: <span className="sr-only">Take off</span> },
              ]}
              rows={cohort.data.members.map((member) => ({
                key: member.userId,
                cells: {
                  name: member.displayName ?? 'no profile name',
                  id: member.userId,
                  remove: canEditCohort ? (
                    <BeeUninviteForm
                      csrfField={<CsrfField />}
                      userId={member.userId}
                      name={member.displayName ?? member.userId}
                    />
                  ) : null,
                },
              }))}
              empty="Nobody is invited."
            />
            {canEditCohort ? (
              <BeeInviteForm csrfField={<CsrfField />} max={cohort.data.max} />
            ) : (
              <output className="block text-sm text-foreground-muted">
                Changing the invite list or the countries needs <Key>permission.flag.edit</Key>,
                which you do not hold.
              </output>
            )}
          </div>
        ) : (
          <ReadNotice reason={cohort.reason} />
        )}
      </Panel>

      <Panel title="Questionnaire" description="What Bee asks instead of a swipe.">
        <div className="space-y-2 text-sm">
          {overview.ok ? (
            <p data-testid="bee-question-counts">
              {overview.data.questions.live} live, {overview.data.questions.draft} draft,{' '}
              {overview.data.questions.retired} retired.
            </p>
          ) : null}
          <p>
            <EditorLink href={BEE_QUESTIONS_PATH}>Open the questionnaire</EditorLink> to write,
            publish and retire questions (<Key>permission.catalog.edit</Key>).
          </p>
        </div>
      </Panel>

      <FlagStates flags={DATING_CONSOLES['bee-experiments'].flags} result={flags} />
      <RuleSettings
        console="bee-experiments"
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
      />
    </>
  );
}
