/**
 * One application or membership (TASK-106f · `MON-3`; ADR-162): its standing
 * (state, billing, reason), every audit with a result per criterion, the
 * decisions its state allows, and the audit form while a review or a
 * membership is live. Audits are append-only; a mistake is another audit.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import { IdSchema, certificationAuditable } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { AuditForm, DecisionControls } from '@/components/certified-partners/controls';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  APPLICATIONS_PATH,
  CERTIFICATION_STATE_TONES,
  CPP_OUTCOMES,
  STATEMENTS_PATH,
  businessPath,
  cppOutcomeOf,
  instantText,
  listHref,
  programPath,
} from '@/lib/certified-partner-consoles';
import { can } from '@/lib/operator';
import { getCertification, getProgram } from '@/lib/server/certified-partners';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Application' };

export default async function ApplicationPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly certificationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const certificationId = decodeURIComponent((await params).certificationId);
  const outcome = cppOutcomeOf((await searchParams)['done']);
  if (!IdSchema.safeParse(certificationId).success) {
    return (
      <>
        <PageHeader title="Application" />
        <EmptyNotice>That is not an application id.</EmptyNotice>
      </>
    );
  }

  const [session, certification] = await Promise.all([
    currentSession(),
    getCertification(certificationId),
  ]);
  if (!certification.ok) {
    return (
      <>
        <PageHeader title="Application" />
        {certification.reason === 'not_found' ? (
          <EmptyNotice>
            No application has that id.{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={APPLICATIONS_PATH as Route}
            >
              Back to the applications
            </Link>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={certification.reason} />
        )}
      </>
    );
  }
  const current = certification.data;
  const program = await getProgram(current.programId);
  const canManage = can(session, 'permission.services.manage');
  const labelOf = new Map(
    program.ok ? program.data.criteria.map((criterion) => [criterion.key, criterion.label]) : [],
  );

  return (
    <>
      <PageHeader
        title={`Application to ${current.programName}`}
        description={`Business ${current.businessId} — ${current.state}.`}
      />

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {CPP_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Standing">
        <Facts
          items={[
            [
              'State',
              <Badge key="state" size="sm" mono tone={CERTIFICATION_STATE_TONES[current.state]}>
                {current.state}
              </Badge>,
            ],
            [
              'Billing',
              current.billingStatus === 'past_due'
                ? 'past due — a statement failed; the badge and new referrals are withheld until it is paid'
                : 'current',
            ],
            [
              'Program',
              <Link
                key="program"
                className="text-link underline underline-offset-2"
                href={programPath(current.programId) as Route}
              >
                {current.programName}
              </Link>,
            ],
            [
              'Business',
              <Link
                key="business"
                className="text-link underline underline-offset-2"
                href={businessPath(current.businessId) as Route}
              >
                {current.businessId}
              </Link>,
            ],
            ['Reason', current.reason ?? '—'],
            ['Applied', instantText(current.appliedAt)],
            ['Certified', instantText(current.certifiedAt)],
            ['Last decided', instantText(current.decidedAt)],
          ]}
        />
        <p className="mt-3 text-sm">
          <Link
            className="text-link underline underline-offset-2"
            href={listHref(STATEMENTS_PATH, { businessId: current.businessId }) as Route}
          >
            This business&rsquo;s statements
          </Link>
        </p>
      </Panel>

      <Panel
        title="Audits"
        description="Oldest first; the latest decides whether certify is possible. Never edited."
      >
        {current.audits.length === 0 ? (
          <EmptyNotice>No audit has been recorded.</EmptyNotice>
        ) : (
          <ol className="space-y-4">
            {current.audits.map((audit, index) => (
              <li key={audit.id} className="space-y-2">
                <p className="text-sm">
                  Audit {index + 1} — {instantText(audit.auditedAt)} —{' '}
                  <Badge size="sm" mono tone={audit.passed ? 'success' : 'danger'}>
                    {audit.passed ? 'passed' : 'failed'}
                  </Badge>
                  {audit.note === null ? null : (
                    <span className="text-foreground-muted"> — {audit.note}</span>
                  )}
                </p>
                <DataTable
                  caption={`Audit ${index + 1} results`}
                  columns={[
                    { key: 'criterion', header: 'Criterion' },
                    { key: 'result', header: 'Result' },
                    { key: 'note', header: 'Note' },
                  ]}
                  rows={audit.results.map((result) => ({
                    key: result.criterionKey,
                    cells: {
                      criterion: (
                        <>
                          <span className="font-mono">{result.criterionKey}</span>
                          {labelOf.has(result.criterionKey)
                            ? ` — ${labelOf.get(result.criterionKey) ?? ''}`
                            : null}
                        </>
                      ),
                      result: result.passed ? 'passed' : 'failed',
                      note: result.note ?? '—',
                    },
                  }))}
                  empty="No result."
                />
              </li>
            ))}
          </ol>
        )}
      </Panel>

      <Panel title="Decision">
        {canManage ? (
          <DecisionControls certification={current} csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Deciding an application needs <Key>permission.services.manage</Key>, which you do not
            hold.
          </output>
        )}
      </Panel>

      {canManage && certificationAuditable(current.state) ? (
        <Panel
          title="Record an audit"
          description="A result for every criterion of the program. Certify needs the latest audit to pass all of them."
        >
          {program.ok ? (
            <AuditForm certification={current} program={program.data} csrfField={<CsrfField />} />
          ) : (
            <ReadNotice reason={program.reason} />
          )}
        </Panel>
      ) : null}
    </>
  );
}
