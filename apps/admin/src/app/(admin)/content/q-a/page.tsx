/**
 * Content ▸ Q&A (`QA-1`, feature map §20, §40 · P83d).
 *
 * The question queue, plus the rules behind Q&A explained in one place. §40
 * gives this node one row and §20 gives the Super Admin "Enable by category,
 * permissions, limits, voting, templates, moderation, role labeling" — of which
 * every item but moderation is a `qa.*` config row or a feature flag with an
 * audited editor already, so this page **explains them and links to the
 * editor** rather than offering a second place the same value is written from.
 *
 * ## Every status, narrowed by a query
 *
 * `removed` is the appeal list and `deleted` is what a reader withdrew; a
 * moderator looking at a complaint needs both, so nothing is hidden by default
 * and the filter is a query rather than a status the screen assumes.
 *
 * ## There is no business-side queue to mirror
 *
 * A question is *about* the listing, so its subject may not decide what stays
 * visible (PRD §12 q558). This console and a `trust.action` `remove_content`
 * from Trust & Safety are the only two ways a Q&A post comes down, and that is
 * said on the screen because an operator reasonably expects a business console
 * to have one.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';
import { COMMUNITY_POST_STATUSES, type CommunityPostStatus } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { FlagStates } from '@/components/dating/rule-panels';
import { QaQuestionRow } from '@/components/qa/qa-rows';
import { SettingsScreen } from '@/components/config/settings-screen';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { QA_CONSOLE, QA_DECISION_OUTCOMES, QA_RULE_EDITORS } from '@/lib/qa-console';
import { QA_PAGE_SIZE, listQuestions, qaSettings } from '@/lib/server/qa';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Q&A' };

const PATH = '/content/q-a';

export default async function QaPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined =>
    typeof params[name] === 'string' ? params[name] : undefined;

  const status = toStatus(pick('status'));
  const businessId = pick('businessId');
  const offset = toOffset(pick('offset'));

  const [session, page, settings, config, flags] = await Promise.all([
    currentSession(),
    listQuestions({
      ...(businessId === undefined ? {} : { businessId }),
      ...(status === undefined ? {} : { status: [status] }),
      offset,
    }),
    qaSettings(),
    listConfig(),
    listFlags(),
  ]);

  const canModerate = session !== undefined && can(session, 'permission.content.moderate');
  const canEditConfig = session !== undefined && can(session, 'permission.config.edit');

  /*
   * What a decision did, read back off the URL against a **closed list** —
   * never echoed raw. The form that made the decision unmounts with it (a
   * removed question is no longer `published`), so this is the only place the
   * outcome can be said. P52's rule.
   */
  const decidedParam = pick('decided');
  const decided = QA_DECISION_OUTCOMES.find((outcome) => outcome === decidedParam);
  const here = href({ status, businessId, offset });

  return (
    <>
      <PageHeader
        title="Q&A"
        description="Questions asked about listings, and their answers. Removing one keeps the row and its reason — an appeal has to point at something — and a question that comes down leaves its answers standing. There is no business-side queue: a question is about the listing, so its subject may not decide what stays visible."
      />

      {decided === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {decided === 'removed'
            ? 'Removed. The row and its reason stay, so an appeal has something to point at.'
            : 'Already removed — no second audit row was written.'}
        </output>
      )}

      <Panel
        title="Questions"
        description={
          page.ok
            ? pageSummary(page.data.items.length, page.data.total, 'questions on this page')
            : undefined
        }
        actions={
          <form className="flex flex-wrap items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: 'Every status' },
                ...COMMUNITY_POST_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Input name="businessId" label="Listing id" mono defaultValue={businessId ?? ''} />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      >
        {page.ok ? (
          page.data.items.length === 0 ? (
            <EmptyNotice>
              {status === undefined
                ? 'Nobody has asked anything yet. Q&A ships behind the business_qa flag, which seeds off, so an empty queue is the normal state until somebody turns it on.'
                : `No ${status} questions.`}
            </EmptyNotice>
          ) : (
            <div>
              {page.data.items.map((question) => (
                <QaQuestionRow
                  key={question.id}
                  question={question}
                  canModerate={canModerate}
                  returnTo={here}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={page.reason} />
        )}

        {page.ok && (offset > 0 || page.data.total > offset + page.data.items.length) ? (
          <p className="flex gap-4 pt-3 text-sm">
            {offset > 0 ? (
              <Link
                href={href({ status, businessId, offset: Math.max(0, offset - QA_PAGE_SIZE) })}
                className="underline underline-offset-4"
              >
                Previous
              </Link>
            ) : null}
            {page.data.total > offset + page.data.items.length ? (
              <Link
                href={href({ status, businessId, offset: offset + QA_PAGE_SIZE })}
                className="underline underline-offset-4"
              >
                Next
              </Link>
            ) : null}
          </p>
        ) : null}
      </Panel>

      <Panel
        title="Enablement, limits and the grounded answer"
        description="§20's Super Admin column, resolved. Every value is a config row or a flag with an audited editor already, so this page shows them and links to it."
      >
        {settings.ok ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pb-4 text-sm">
            <dt className="text-foreground-muted">Enabled categories</dt>
            <dd className="font-mono">
              {settings.data.enabledCategories.length === 0
                ? 'empty — no rule, so every category takes questions'
                : settings.data.enabledCategories.join(' · ')}
            </dd>
            <dt className="text-foreground-muted">RAG prompt</dt>
            <dd className="font-mono">{settings.data.ragPromptKey}</dd>
            <dt className="text-foreground-muted">Answers carried per question</dt>
            <dd className="font-mono">{settings.data.limits.answersPerQuestion}</dd>
          </dl>
        ) : (
          <ReadNotice reason={settings.reason} />
        )}

        <p className="pb-4 text-sm text-foreground-muted">
          The grounded answer needs a prompt registered under that key —{' '}
          <Link href={QA_RULE_EDITORS.prompts as Route} className="underline underline-offset-4">
            AI ▸ Models/Prompts
          </Link>{' '}
          — and it ships unregistered, which is one of the six ways{' '}
          <span className="font-mono">available: false</span> is answered. §29 sells no Q&amp;A
          tier, so nothing here is a plan capability and no entitlement gates it.
        </p>

        <SettingsScreen
          settings={config}
          canEdit={canEditConfig}
          keys={QA_CONSOLE.keys}
          emptyMessage="None of these keys is catalogued, which means the config seed has not been run against this database."
        />

        <FlagStates flags={QA_CONSOLE.flags} result={flags} />
      </Panel>
    </>
  );
}

function href(query: {
  status: CommunityPostStatus | undefined;
  businessId: string | undefined;
  offset: number;
}): Route {
  const params = new URLSearchParams();
  if (query.status !== undefined) params.set('status', query.status);
  if (query.businessId !== undefined && query.businessId !== '') {
    params.set('businessId', query.businessId);
  }
  if (query.offset > 0) params.set('offset', String(query.offset));
  return (params.size === 0 ? PATH : `${PATH}?${params.toString()}`) as Route;
}

/** A hand-edited status narrows nothing rather than reaching the API to be refused. */
function toStatus(value: string | undefined): CommunityPostStatus | undefined {
  return COMMUNITY_POST_STATUSES.find((status) => status === value);
}

function toOffset(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}
