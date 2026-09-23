/**
 * Trust & Safety ▸ Spam/Fraud/Deception (`TS-3`, feature map §31 rows 4 and 5,
 * §40 · P85e · TASK-085e).
 *
 * The §40 node has named TASK-085 since P31 and rendered through the catch-all
 * ever since, with the comment "the automated detectors are P85's. Until they
 * exist, the signals this screen would rank are not being produced." They
 * exist: nine of them, across three prompts, and `/admin/trust/detections` has
 * answered six routes since P85b that nothing has ever called.
 *
 * ## The whole screen reads and measures, and it cannot act
 *
 * There is no decision here. A finding that crossed `trust.detector_thresholds`
 * opened a **case**, and deciding a case is the Moderation Queue's behind that
 * desk's own permission — so each filed row links there rather than offering a
 * second door into enforcement with a different guard. P55's rule about a
 * console that would otherwise be a transition with no honest actor, and the
 * API's own header says the same thing in the same words.
 *
 * What it *can* do is the two things nobody else can: say a detector was wrong,
 * and version the weights one of them scores with.
 *
 * ## The one number this screen exists to make possible
 *
 * `trust.detector_thresholds` ships with **no value**, deliberately: the
 * confidence at which a machine opens a case about a person is a policy
 * decision and ADR-100 refuses to invent one. But nobody can pick a first
 * threshold from nothing, and `detection_feedback` is the measurement that
 * makes the second one defensible — which is why the queue below is not a log
 * but a worklist, and why a detector nobody has judged reports a
 * false-positive rate of **blank rather than zero**. An unmeasured detector
 * that looked like a perfect one is the single most misleading thing this
 * screen could say.
 *
 * ## Three things a reviewer should not have to go and find
 *
 * - **A finding carries no text.** The quotation a model returned is on the
 *   policy finding beside the queue item, under the owning module's retention;
 *   `trust_detections.detail` is numbers and the threshold in force.
 * - **`caseId: null` is not an error.** It is either a score that reached only
 *   `trust.detector_flag_thresholds` — annotate, do not file — or a filing that
 *   failed and left a row saying so. Both are worth seeing, which is why
 *   `?filed=false` is a filter rather than a hidden state.
 * - **The thresholds are shown and not edited.** They are `config` rows and
 *   Trust & Safety ▸ Rules edits the whole `trust.` family through one prefix.
 *   A second editor here would be a second place for one decision.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import {
  ActivateVersion,
  MarkDetection,
  ModelVersionForm,
} from '@/components/trust/detection-forms';
import {
  DECEPTION_MODEL_KEY,
  DETECTION_PAGE_SIZE,
  DETECTION_WINDOW_DAYS,
  DETECTOR_LABELS,
  TRUST_DETECTORS,
  VERDICT_LABELS,
  detectionsHref,
  filtersFrom,
} from '@/lib/detections-console';
import { can } from '@/lib/operator';
import {
  detectionModelHistory,
  detectorDashboard,
  listDetections,
  type DetectorTally,
} from '@/lib/server/trust';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Spam/Fraud/Deception' };

export default async function DetectionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const filters = filtersFrom(query);

  const [session, dashboard, page, models] = await Promise.all([
    currentSession(),
    detectorDashboard(),
    listDetections({
      detector: filters.detector,
      filed: filters.filed,
      verdict: filters.verdict,
      limit: DETECTION_PAGE_SIZE,
    }),
    detectionModelHistory(DECEPTION_MODEL_KEY),
  ]);

  const canManage = session !== undefined && can(session, 'permission.case.manage');
  const thresholds = dashboard.ok ? dashboard.data.thresholds : {};
  const flagThresholds = dashboard.ok ? dashboard.data.flagThresholds : {};
  const configured = Object.keys(thresholds).length > 0 || Object.keys(flagThresholds).length > 0;

  return (
    <>
      <PageHeader
        title="Spam/Fraud/Deception"
        description="What the automated detectors found, and how often they were right. This screen reads and measures; deciding a case is the Moderation Queue’s."
      />

      {configured ? null : (
        <Panel title="Nothing is being detected yet">
          <div className="space-y-2 text-sm text-foreground-muted">
            <p>
              <span className="font-mono">trust.detector_thresholds</span> and{' '}
              <span className="font-mono">trust.detector_flag_thresholds</span> are both empty,
              which is the shipped state. With no number in either, the detectors are{' '}
              <strong>never asked</strong> — a fresh deployment sends nobody&rsquo;s words to a
              vendor at all — and the table below will stay empty however much is written on the
              platform.
            </p>
            <p>
              Set one at{' '}
              <Link
                className="text-link underline underline-offset-2"
                href={'/trust-safety/rules' as Route}
              >
                Trust &amp; Safety ▸ Rules
              </Link>
              . The flag <span className="font-mono">trust_detectors</span> must also be on, at{' '}
              <Link
                className="text-link underline underline-offset-2"
                href={'/system/feature-flags' as Route}
              >
                System ▸ Feature Flags
              </Link>
              , and the prompt <span className="font-mono">trust.detector_prompt_key</span> names
              must be written at{' '}
              <Link
                className="text-link underline underline-offset-2"
                href={'/ai/models-prompts' as Route}
              >
                AI ▸ Models/Prompts
              </Link>
              . The Deception Detector needs none of the three: it is arithmetic, and only the
              threshold.
            </p>
          </div>
        </Panel>
      )}

      <Panel
        title={`Detectors — last ${dashboard.ok ? dashboard.data.days : DETECTION_WINDOW_DAYS} days`}
        description="Counts beside the numbers that produced them. A rate nobody has judged is blank, never zero."
      >
        {dashboard.ok ? (
          <DataTable
            caption="Each detector, its findings, and how often a person agreed"
            columns={[
              { key: 'detector', header: 'Detector' },
              { key: 'threshold', header: 'Case at', numeric: true, mono: true },
              { key: 'flag', header: 'Flag at', numeric: true, mono: true },
              { key: 'detections', header: 'Findings', numeric: true },
              { key: 'filed', header: 'Cases', numeric: true },
              { key: 'judged', header: 'Judged', numeric: true },
              { key: 'rate', header: 'False positives', numeric: true },
            ]}
            rows={dashboard.data.detectors.map((tally) => ({
              key: tally.detector,
              cells: {
                detector: (
                  <Link
                    className="text-link underline underline-offset-2"
                    href={detectionsHref({ ...filters, detector: tally.detector }) as Route}
                  >
                    {DETECTOR_LABELS[tally.detector]}
                  </Link>
                ),
                threshold: number(thresholds[tally.detector]),
                flag: number(flagThresholds[tally.detector]),
                detections: tally.detections,
                filed: tally.filed,
                judged: tally.falsePositives + tally.truePositives,
                rate: rate(tally),
              },
            }))}
            empty="No detector has been asked anything in this window."
          />
        ) : (
          <ReadNotice reason={dashboard.reason} />
        )}
      </Panel>

      <Panel
        title="Findings"
        description="One row per detector, per subject, per UTC day. No row carries the text that was scored."
      >
        <nav aria-label="Filter findings" className="flex flex-wrap gap-2 pb-4 text-sm">
          <FilterLink href={detectionsHref()} active={isUnfiltered(filters)} label="All" />
          {TRUST_DETECTORS.map((detector) => (
            <FilterLink
              key={detector}
              href={detectionsHref({ ...filters, detector })}
              active={filters.detector === detector}
              label={DETECTOR_LABELS[detector]}
            />
          ))}
          <FilterLink
            href={detectionsHref({ ...filters, filed: true })}
            active={filters.filed === true}
            label="Opened a case"
          />
          <FilterLink
            href={detectionsHref({ ...filters, filed: false })}
            active={filters.filed === false}
            label="No case"
          />
          <FilterLink
            href={detectionsHref({ ...filters, verdict: 'false_positive' })}
            active={filters.verdict === 'false_positive'}
            label="Marked wrong"
          />
        </nav>

        {page.ok ? (
          <>
            <DataTable
              caption="Automated detections, newest first"
              columns={[
                { key: 'detector', header: 'Detector' },
                { key: 'subject', header: 'Subject', mono: true },
                { key: 'score', header: 'Score', numeric: true, mono: true },
                { key: 'threshold', header: 'Threshold', numeric: true, mono: true },
                { key: 'model', header: 'Model' },
                { key: 'case', header: 'Case' },
                { key: 'verdict', header: 'Verdict' },
              ]}
              rows={page.data.items.map((item) => ({
                key: item.id,
                cells: {
                  detector: (
                    <>
                      <span className="block">{DETECTOR_LABELS[item.detector]}</span>
                      <span className="block text-xs text-foreground-muted">{item.foundOn}</span>
                    </>
                  ),
                  subject: (
                    <>
                      <span className="block">{item.entityType}</span>
                      <Link
                        className="text-link underline underline-offset-2"
                        href={`/users/${encodeURIComponent(item.entityId)}` as Route}
                      >
                        {item.entityId}
                      </Link>
                    </>
                  ),
                  score: item.score.toFixed(2),
                  threshold: item.threshold.toFixed(2),
                  model: (
                    <span className="text-xs text-foreground-muted">
                      {item.modelKey ?? <Dash />}
                      {item.modelVersion === null ? '' : ` v${String(item.modelVersion)}`}
                    </span>
                  ),
                  case:
                    item.caseId === null ? (
                      <span className="text-xs text-foreground-muted">
                        Recorded, not filed — the flag threshold only, or a filing that failed.
                      </span>
                    ) : (
                      <Link
                        className="text-link underline underline-offset-2"
                        href={
                          `/trust-safety/moderation-queue/${encodeURIComponent(item.caseId)}` as Route
                        }
                      >
                        Open the case
                      </Link>
                    ),
                  verdict: canManage ? (
                    <MarkDetection
                      detectionId={item.id}
                      current={item.feedback?.verdict}
                      filters={filters}
                      csrfField={<CsrfField />}
                    />
                  ) : item.feedback === null ? (
                    <Dash />
                  ) : (
                    <span>
                      {VERDICT_LABELS[item.feedback.verdict]}
                      <span className="block text-xs text-foreground-muted">
                        {item.feedback.source === 'case_decision'
                          ? 'derived from the case decision'
                          : 'marked here'}
                      </span>
                    </span>
                  ),
                },
              }))}
              empty="No finding matches this filter. With no threshold written, that is the expected state rather than a quiet platform."
            />
            <p className="pt-3 text-sm text-foreground-muted">
              {pageSummary(page.data.items.length, page.data.total, 'findings')}
            </p>
            {canManage ? null : (
              <p className="pt-2 text-xs text-foreground-muted">
                Marking a finding right or wrong needs{' '}
                <span className="font-mono">permission.case.manage</span>, which this account does
                not hold.
              </p>
            )}
          </>
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>

      <Panel
        title="The Deception Detector’s weights"
        description="Seven account signals, scored by arithmetic. No model is asked, and no address or IP is ever read."
      >
        {models.ok ? (
          <div className="space-y-4">
            <p className="text-sm text-foreground-muted">
              Every other detector on this screen is one prompt&rsquo;s answer. This one is a sum:
              each signal contributes its weight, and the total is normalised to 0&ndash;1 so it can
              share <span className="font-mono">trust.detector_thresholds</span> with the rest. It
              runs nightly over the accounts this module has already heard about — a report, a case
              or a location finding — and never over everybody, which is the difference between
              &ldquo;is this complaint part of a pattern?&rdquo; and &ldquo;who looks
              suspicious?&rdquo;.
            </p>

            <DataTable
              caption="Written versions of the deception weights"
              columns={[
                { key: 'version', header: 'Version', numeric: true },
                { key: 'notes', header: 'Notes' },
                { key: 'written', header: 'Written', mono: true },
                { key: 'state', header: 'State' },
              ]}
              rows={models.data.versions.map((version) => ({
                key: version.id,
                cells: {
                  version: version.version,
                  notes: version.notes ?? <Dash />,
                  written: version.createdAt,
                  state: version.active ? (
                    <strong>Scoring</strong>
                  ) : canManage ? (
                    <ActivateVersion
                      versionId={version.id}
                      filters={filters}
                      csrfField={<CsrfField />}
                    />
                  ) : (
                    <Dash />
                  ),
                },
              }))}
              empty={
                <EmptyNotice>
                  No version has been written, so the catalogued weights are what scores. That is
                  the shipped state, and it is a working one — the deciding number is the threshold,
                  not these.
                </EmptyNotice>
              }
            />

            {canManage ? (
              <ModelVersionForm
                detectorKey={models.data.key}
                current={activeParams(models.data)}
                filters={filters}
                csrfField={<CsrfField />}
              />
            ) : (
              <p className="text-xs text-foreground-muted">
                Writing a version needs <span className="font-mono">permission.case.manage</span>.
                The parameters in force are{' '}
                <code className="font-mono text-xs break-all">
                  {JSON.stringify(activeParams(models.data))}
                </code>
                .
              </p>
            )}
          </div>
        ) : (
          <ReadNotice reason={models.reason} />
        )}
      </Panel>

      <Panel title="What this screen deliberately cannot do">
        <ul className="space-y-2 text-sm text-foreground-muted">
          <li>
            <strong>It takes no action against anybody.</strong> A finding that crossed the case
            threshold opened a case, and warning, removing, restricting, suspending and banning are
            decided at{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/trust-safety/moderation-queue' as Route}
            >
              Trust &amp; Safety ▸ Moderation Queue
            </Link>
            , behind that desk&rsquo;s own permission. Two doors into enforcement with two guards is
            the arrangement a single queue exists to prevent.
          </li>
          <li>
            <strong>It shows no text.</strong> A detection row is numbers, a threshold and a
            subject. The quotation a model returned rides the policy finding beside the queue item,
            where the owning module&rsquo;s retention applies to it.
          </li>
          <li>
            <strong>It edits no threshold.</strong> Those are{' '}
            <span className="font-mono">config</span> rows and{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/trust-safety/rules' as Route}
            >
              Trust &amp; Safety ▸ Rules
            </Link>{' '}
            is their one editor. What the model is asked, and how long it has to answer, is
            explained at{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/ai/safety-models' as Route}
            >
              AI ▸ Safety Models
            </Link>
            .
          </li>
        </ul>
      </Panel>
    </>
  );
}

function FilterLink({
  href,
  active,
  label,
}: {
  readonly href: string;
  readonly active: boolean;
  readonly label: string;
}): React.JSX.Element {
  return (
    <Link
      href={href as Route}
      aria-current={active ? 'page' : undefined}
      className={`rounded-card border px-3 py-1 ${
        active ? 'border-link text-link' : 'border-border text-foreground-muted'
      }`}
    >
      {label}
    </Link>
  );
}

function isUnfiltered(filters: {
  readonly detector: unknown;
  readonly filed: unknown;
  readonly verdict: unknown;
}): boolean {
  return (
    filters.detector === undefined && filters.filed === undefined && filters.verdict === undefined
  );
}

/** A threshold, or a dash where none is written. Never a zero. */
function number(value: number | undefined): React.ReactNode {
  return value === undefined ? <Dash /> : value.toFixed(2);
}

/**
 * The false-positive rate, or a sentence saying nobody has judged one.
 *
 * `null` and `0` say opposite things and the API is careful to answer the first
 * where it means it, so the screen must be equally careful not to print the
 * second. A percentage is rounded to a whole number because a rate over a
 * handful of judgements has no business showing decimals.
 */
function rate(tally: DetectorTally): React.ReactNode {
  if (tally.falsePositiveRate === null) {
    return <span className="text-xs text-foreground-muted">not judged</span>;
  }
  return `${String(Math.round(tally.falsePositiveRate * 100))}%`;
}

/** The parameters a new version should start from: the active ones, else the catalogue's. */
function activeParams(history: {
  readonly versions: readonly { readonly active: boolean; readonly params: unknown }[];
  readonly catalogued: unknown;
}): unknown {
  return history.versions.find((version) => version.active)?.params ?? history.catalogued;
}
