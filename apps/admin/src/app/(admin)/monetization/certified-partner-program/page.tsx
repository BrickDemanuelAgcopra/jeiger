/**
 * Monetization ▸ Certified Partner Program (TASK-106f · `MON-3`; feature map
 * §39 "Certified Partner Program", §40; ADR-162, ADR-163). Replaces the
 * TASK-106 placeholder.
 *
 * - **How it is priced** — the two `fee_schedule` streams the program's id
 *   prices as `partner_id` (`referral_commission`, `certified_membership`),
 *   written on Revenue Streams like every other fee; the `certified_partners`
 *   flag, asked only when something begins.
 * - **Programs** — one per category, each opening its own page (definition,
 *   open/close, edit).
 * - **Queues** — applications, referred jobs (disputes) and statements, each a
 *   page of its own.
 * - **New program** — for a `permission.services.manage` holder; everybody
 *   else reads a sentence naming the key.
 *
 * Every read asks `permission.services.read` (PRD §12 q1100).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { Key } from '@/components/dating/rule-panels';
import { ProgramForm, type CategoryOption } from '@/components/certified-partners/program-form';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  APPLICATIONS_PATH,
  CPP_OUTCOMES,
  REFERRAL_JOBS_PATH,
  STATEMENTS_PATH,
  cppOutcomeOf,
  instantText,
  listHref,
  programPath,
} from '@/lib/certified-partner-consoles';
import { REVENUE_STREAMS_PATH } from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import { listPrograms } from '@/lib/server/certified-partners';
import { currentSession } from '@/lib/server/roles';
import { listCategories } from '@/lib/server/taxonomy';

export const metadata: Metadata = { title: 'Certified Partner Program' };

const QUEUES: readonly { readonly href: string; readonly label: string; readonly what: string }[] =
  [
    {
      href: listHref(APPLICATIONS_PATH, { state: 'applied' }),
      label: 'New applications',
      what: 'Waiting for a review to start.',
    },
    {
      href: listHref(APPLICATIONS_PATH, { state: 'under_review' }),
      label: 'Under review',
      what: 'Waiting for an audit and a decision.',
    },
    {
      href: listHref(APPLICATIONS_PATH, {}),
      label: 'Every application and member',
      what: 'By program and state, newest first.',
    },
    {
      href: listHref(REFERRAL_JOBS_PATH, { state: 'disputed' }),
      label: 'Disputed commissions',
      what: 'A member contests what a referred job owes. Answering needs permission.finance.manage.',
    },
    {
      href: listHref(REFERRAL_JOBS_PATH, {}),
      label: 'Every referred job',
      what: 'Its value, its commission and every entry that moved it.',
    },
    {
      href: listHref(STATEMENTS_PATH, { status: 'failed' }),
      label: 'Failed statements',
      what: 'The member is past due: the badge and new referrals are withheld until it is paid.',
    },
    {
      href: listHref(STATEMENTS_PATH, {}),
      label: 'Every statement',
      what: 'One per member, month and currency.',
    },
  ];

export default async function CertifiedPartnerProgramPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const outcome = cppOutcomeOf((await searchParams)['done']);
  const [session, programs, categories] = await Promise.all([
    currentSession(),
    listPrograms(),
    listCategories({ kind: 'business' }),
  ]);
  const canManage = can(session, 'permission.services.manage');
  const categoryName = new Map(
    categories.ok ? categories.data.map((category) => [category.id, category.name]) : [],
  );
  const taken = new Set(programs.ok ? programs.data.map((program) => program.categoryId) : []);
  const options: readonly CategoryOption[] | null = categories.ok
    ? categories.data
        .filter((category) => category.status === 'active' && !taken.has(category.id))
        .map((category) => ({ value: category.id, label: `${category.name} (${category.slug})` }))
        .toSorted((a, b) => a.label.localeCompare(b.label))
    : null;

  return (
    <>
      <PageHeader
        title="Certified Partner Program"
        description="Service businesses certified in a category after an audit. Each Request-a-Quote lead a member wins in that category becomes a referred job, and the value the member reports owes a referral commission; members also pay a monthly membership."
      />

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {CPP_OUTCOMES[outcome]}
        </output>
      )}

      <Panel
        title="How it is priced"
        description="No number on this page is a fee. Both prices are fee_schedule rows keyed on the program's id as the partner."
      >
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>
            <Key>referral_commission</Key> — a share of each referred job&rsquo;s value (or a fixed
            fee), fixed on the job the first time its value is reported and never more than the
            value. A program with no row charges nothing (PRD §12 q1095).
          </li>
          <li>
            <Key>certified_membership</Key> — billed monthly in advance on the member&rsquo;s
            statement, with the month&rsquo;s commission entries net of claw-backs. A statement
            whose claw-backs win carries a credit forward instead of refunding it.
          </li>
          <li>
            Both are written on{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={REVENUE_STREAMS_PATH as Route}
            >
              Revenue Streams
            </Link>{' '}
            with the program&rsquo;s id in <em>Partner id</em>; each program&rsquo;s page shows the
            rows that name it.
          </li>
          <li>
            The <Key>certified_partners</Key> flag is asked only when something begins — a business
            applying, a job being opened. Withdrawing, reporting and disputing are never gated.
          </li>
        </ul>
      </Panel>

      <Panel
        title="Programs"
        description="One per category, newest first. GET /admin/certified-programs."
      >
        {programs.ok ? (
          <DataTable
            caption="Certified programs, newest first"
            columns={[
              { key: 'name', header: 'Program' },
              { key: 'category', header: 'Category' },
              { key: 'state', header: 'State' },
              { key: 'criteria', header: 'Criteria', numeric: true },
              { key: 'estimates', header: 'Ranges', numeric: true },
              { key: 'created', header: 'Created', mono: true },
            ]}
            rows={programs.data.map((program) => ({
              key: program.id,
              cells: {
                name: (
                  <Link
                    className="text-link underline underline-offset-2"
                    href={programPath(program.id) as Route}
                  >
                    {program.name}
                  </Link>
                ),
                category: categoryName.get(program.categoryId) ?? (
                  <span className="font-mono">{program.categoryId}</span>
                ),
                state: (
                  <Badge
                    size="sm"
                    mono
                    tone={
                      program.state === 'open'
                        ? 'success'
                        : program.state === 'draft'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {program.state}
                  </Badge>
                ),
                criteria: program.criteria.length,
                estimates: program.estimates.length,
                created: instantText(program.createdAt),
              },
            }))}
            empty="No program has been created. Write a draft below."
          />
        ) : (
          <ReadNotice reason={programs.reason} />
        )}
      </Panel>

      <Panel title="Queues">
        <ul className="space-y-2 text-sm">
          {QUEUES.map((queue) => (
            <li key={queue.href}>
              <Link className="text-link underline underline-offset-2" href={queue.href as Route}>
                {queue.label}
              </Link>{' '}
              <span className="text-foreground-muted">— {queue.what}</span>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel
        title="New program"
        description="A draft takes no applications. Its criteria can change until it opens; its name, badge and ranges always can."
      >
        {canManage ? (
          <ProgramForm categories={options} csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Creating or changing a program needs <Key>permission.services.manage</Key>, which you do
            not hold.
          </output>
        )}
      </Panel>
    </>
  );
}
