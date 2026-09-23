/**
 * Restaurants ▸ Surveys (`REV-3`, feature map §16 row 8, §22, §40 · P85e ·
 * TASK-085e).
 *
 * ## This console has no queue and makes no decision, and that is the design
 *
 * Every other §40 child under a moderation-shaped section is a worklist. This
 * one is not, because **every survey decision belongs to the guest holding the
 * link**: whether to answer, what to say, and whether to say nothing. The
 * platform sends one text after a completed visit and then waits. There is
 * nothing here for an operator to approve, reject, escalate or close, and a
 * screen that invented one would be inventing a decision the feature does not
 * have.
 *
 * So it is the P74 shape at its purest: **explained, then edited through the
 * editor that already owns it**. Nine `survey.*` config rows, resolved for this
 * request's region by the API and rendered back through the one config editor.
 *
 * ## What feature map §16 row 8 actually asks for, read literally
 *
 * Its Business column is "View dashboard" and nothing else. So there is **no
 * per-business template editor** — the questions are the `survey.template`
 * config row, region-scoped, and the obvious guess (a table, a settings
 * service, a screen and a gate) is a requirement nobody wrote. §29's matrix
 * names no survey tier either, so there is **no feature key**: one would refuse
 * every account at `can()`'s `plan` step rather than gate anything, which is
 * q543's fourth sighting. The capability is the `guest_survey` flag, whose
 * `gates` list is empty and which is therefore asked inside the service.
 *
 * ## The three-state thing an operator will otherwise misread
 *
 * The summary paragraph is written by a model and ships **unavailable**, in the
 * sense that the prompt `survey.summary_prompt_key` names is unregistered. A
 * venue's dashboard answers `summary: null` until somebody writes it — which is
 * a configuration decision rather than "nobody has said anything nice", and the
 * business-side screen renders it as a notice rather than an empty panel. This
 * page says which prompt and where to write it, because that is the question an
 * operator arrives with.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import type { ReadFailure } from '@/lib/read-failure';
import { restaurantRules, type RestaurantRules } from '@/lib/server/restaurant';
import type { ReadResult } from '@/lib/server/read';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Surveys' };

/** The reason a panel has nothing to draw. Unreachable while the read succeeded. */
function readFailure(rules: ReadResult<RestaurantRules>): ReadFailure {
  return rules.ok ? 'unavailable' : rules.reason;
}

/**
 * The nine rows, in the order an operator meets them: what is asked, when it is
 * sent, how long it lives, then the two model calls and their bounds.
 *
 * Listed rather than taken by `survey.` prefix, so that the order is a decision
 * and a tenth row added later has to be placed by somebody rather than landing
 * wherever the catalogue happens to put it.
 */
const SURVEY_KEYS = [
  'survey.template',
  'survey.delay_minutes',
  'survey.expiry_hours',
  'survey.sentiment_prompt_key',
  'survey.summary_prompt_key',
  'survey.ai_timeout_ms',
  'survey.summary_window_days',
  'survey.summary_min_responses',
  'survey.summary_min_interval_minutes',
] as const;

export default async function RestaurantSurveysPage(): Promise<React.JSX.Element> {
  const [session, rules, settings, flags] = await Promise.all([
    currentSession(),
    restaurantRules(),
    listConfig(),
    listFlags(),
  ]);

  const canEdit = session !== undefined && can(session, 'permission.config.edit');
  /*
   * One read, two panels. `survey` is present exactly when the read
   * succeeded, so the failure is carried as the read's own reason rather
   * than re-derived per panel — which is what stops a panel inventing a
   * third state the API never answers.
   */
  const survey = rules.ok ? rules.data.survey : undefined;
  const flag = flags.ok ? flags.data.find((entry) => entry.key === 'guest_survey') : undefined;

  return (
    <>
      <PageHeader
        title="Surveys"
        description="The guest experience survey: one text after a completed visit, answered by whoever holds the link. This console explains the rules and edits them; it has no queue, because every decision here is the guest’s."
      />

      <Panel
        title="Whether a survey is sent at all"
        description="One flag, asked inside the service rather than by a route guard."
      >
        <div className="space-y-2 text-sm text-foreground-muted">
          <p>
            <span className="font-mono">guest_survey</span> is{' '}
            <strong>{flag === undefined ? 'not catalogued in this database' : flag.state}</strong>.
            Off means no survey is created and none is sent, and a venue&rsquo;s dashboard is empty.
            It does <strong>not</strong> strand a guest: a link already texted keeps working, is
            still readable and can still be answered, because turning a capability off should stop
            new sends rather than break a promise already made to somebody.
          </p>
          <p>
            There is deliberately <strong>no feature key</strong> and no plan tier. §29&rsquo;s
            matrix names none, and a key invented for this would refuse every account at{' '}
            <span className="font-mono">can()</span>&rsquo;s plan step instead of gating anything.
            Edit the flag at{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/system/feature-flags' as Route}
            >
              System ▸ Feature Flags
            </Link>
            .
          </p>
        </div>
      </Panel>

      <Panel
        title="What the survey asks"
        description="survey.template, resolved for this request’s region. There is no per-business editor."
      >
        {survey === undefined ? (
          <ReadNotice reason={readFailure(rules)} />
        ) : (
          <div className="space-y-4">
            <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-foreground-muted">Rated aspects</dt>
              <dd>
                {survey.template.aspects.length === 0 ? (
                  <Dash />
                ) : (
                  survey.template.aspects.join(', ')
                )}
              </dd>
              <dt className="text-foreground-muted">Net Promoter question</dt>
              <dd>{survey.template.askNps ? 'Asked' : 'Not asked'}</dd>
              <dt className="text-foreground-muted">Sent after a visit</dt>
              <dd>{survey.delayMinutes} minutes</dd>
              <dt className="text-foreground-muted">Link lives for</dt>
              <dd>{survey.expiryHours} hours</dd>
            </dl>

            <DataTable
              caption="Custom questions in the survey template"
              columns={[
                { key: 'id', header: 'Id', mono: true },
                { key: 'prompt', header: 'Question' },
                { key: 'kind', header: 'Kind' },
                { key: 'choices', header: 'Choices' },
                { key: 'required', header: 'Required' },
              ]}
              rows={survey.template.questions.map((question) => ({
                key: question.id,
                cells: {
                  id: question.id,
                  prompt: question.prompt,
                  kind: question.kind,
                  choices: question.choices?.join(', ') ?? <Dash />,
                  required: question.required ? 'Yes' : 'No',
                },
              }))}
              empty={
                <EmptyNotice>
                  No custom question is configured, which is the shipped state. §16 names the four
                  aspects and the NPS question and names no custom one, so the library ships empty
                  and the first question is somebody&rsquo;s decision rather than a guess.
                </EmptyNotice>
              }
            />

            <p className="text-xs text-foreground-muted">
              A question&rsquo;s <span className="font-mono">id</span> is what answers are stored
              under, so changing its wording keeps its history and replacing its id starts a new one
              — which is honest, because a question whose words changed is a different question.
              Editing the template never re-tallies answers already given: the survey as asked is
              frozen on each row when it is sent.
            </p>
          </div>
        )}
      </Panel>

      <Panel
        title="The two model calls, and why a venue may see no paragraph"
        description="Both run in the worker, never on a read. Three of their four switches ship closed."
      >
        {survey === undefined ? (
          <ReadNotice reason={readFailure(rules)} />
        ) : (
          <div className="space-y-2 text-sm text-foreground-muted">
            <p>
              <strong>Sentiment</strong> labels one comment positive, neutral or negative —{' '}
              <span className="font-mono">{survey.sentimentPromptKey}</span>.{' '}
              <strong>Summary</strong> writes the venue&rsquo;s paragraph —{' '}
              <span className="font-mono">{survey.summaryPromptKey}</span>. Both are bounded by{' '}
              <span className="font-mono">{survey.aiTimeoutMs}ms</span> and are told the words and
              the numbers and nothing about the guest.
            </p>
            <p>
              Neither prompt is registered on a fresh deployment, so a venue&rsquo;s dashboard
              answers <span className="font-mono">summary: null</span> and its business screen says
              so as a notice rather than drawing an empty panel. Write them at{' '}
              <Link
                className="text-link underline underline-offset-2"
                href={'/ai/models-prompts' as Route}
              >
                AI ▸ Models/Prompts
              </Link>
              ; everything a model is asked anywhere is also bounded by{' '}
              <span className="font-mono">ai.enabled</span>, at{' '}
              <Link
                className="text-link underline underline-offset-2"
                href={'/ai/safety-models' as Route}
              >
                AI ▸ Safety Models
              </Link>
              .
            </p>
            <p>
              A summary is only asked for at all once a venue has{' '}
              <strong>{survey.summaryMinResponses}</strong> answers inside the last{' '}
              <strong>{survey.summaryWindowDays}</strong> days, and not more often than every{' '}
              <strong>{survey.summaryMinIntervalMinutes}</strong> minutes. A paragraph about three
              people is a paragraph about three people, and the bound is what keeps it from reading
              as a verdict on the restaurant.
            </p>
            <p>
              A summary that quotes words nobody wrote is <strong>refused whole</strong> rather than
              trimmed, the same rule the grounded answer follows: an invented quotation reads
              exactly like a real one to whoever is deciding what to do about it.
            </p>
          </div>
        )}
      </Panel>

      <Panel title="What this console deliberately does not have">
        <ul className="space-y-2 text-sm text-foreground-muted">
          <li>
            <strong>A queue.</strong> Nothing here waits on an operator. A survey is sent, and the
            guest holding the link decides everything that happens next.
          </li>
          <li>
            <strong>A per-business template.</strong> §16 row 8&rsquo;s Business column reads
            &ldquo;View dashboard&rdquo; and nothing more, so a venue reads its own figures at its
            dashboard and the questions are set once, here, per region.
          </li>
          <li>
            <strong>A list of answers.</strong> A response is the venue&rsquo;s to read, beside the
            booking it came from and the guest&rsquo;s name — which the venue already holds and used
            to seat the party. There is no reason for this console to hold a second copy of it.
          </li>
        </ul>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        keys={[...SURVEY_KEYS]}
        emptyMessage="No survey settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
