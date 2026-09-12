/**
 * Trust & Safety ▸ Appeals (`TS-1`, feature map §38, §40).
 *
 * Oldest first, rather than worst first. An appeal has no priority of its own,
 * and what makes one urgent is how long somebody has been waiting on it — which
 * is the opposite of how the case queue is ordered, deliberately.
 *
 * `permission.case.manage` is what decides an appeal, not `permission.case.
 * work`: reviewing somebody else's decision is a different grant from making
 * one, which is the whole of feature map §38's role separation on this screen.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { AppealDecision, AppealReview } from '@/components/trust/appeal-decision';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { listAppeals } from '@/lib/server/trust';

export const metadata: Metadata = { title: 'Appeals' };

export default async function AppealsPage(): Promise<React.JSX.Element> {
  const [session, appeals] = await Promise.all([currentSession(), listAppeals()]);
  const canManage = session !== undefined && can(session, 'permission.case.manage');

  return (
    <>
      <PageHeader
        title="Appeals"
        description="Decisions somebody has asked to have looked at again, oldest first — an appeal has no priority of its own, and what makes one urgent is how long it has been waiting."
      />

      {canManage ? null : (
        <output className="block text-sm text-foreground-muted">
          You do not hold <span className="font-mono">permission.case.manage</span>, so the appeals
          are listed and offer no controls. Deciding an appeal is a different grant from making the
          original decision — which is the point of separating them.
        </output>
      )}

      <Panel
        title="Waiting"
        description={
          appeals.ok
            ? pageSummary(appeals.data.items.length, appeals.data.total, 'appeals')
            : undefined
        }
      >
        {appeals.ok ? (
          appeals.data.items.length === 0 ? (
            <EmptyNotice>
              Nothing has been appealed. `trust.appeal_window_days` bounds how long somebody has,
              and `trust.appeal_max_per_case` how many times — both on the Rules screen.
            </EmptyNotice>
          ) : (
            <DataTable
              caption="Appealed cases, oldest first, with the appeal's state and the controls to review and decide it."
              empty="Nothing has been appealed."
              columns={[
                { key: 'case', header: 'Case' },
                { key: 'appeal', header: 'Appeal' },
                { key: 'outcome', header: 'Case status', mono: true },
                { key: 'actions', header: 'Actions taken' },
                { key: 'decide', header: '' },
              ]}
              rows={[...appeals.data.items].map((row) => ({
                key: row.id,
                cells: {
                  case: (
                    <Link
                      className="text-link underline underline-offset-2 font-mono text-xs"
                      href={`/trust-safety/moderation-queue/${row.id}` as Route}
                    >
                      {row.entityType} {row.entityId.slice(0, 8)}
                    </Link>
                  ),
                  appeal: (
                    <Badge mono size="sm" tone="warning">
                      {row.appealStatus}
                    </Badge>
                  ),
                  outcome: row.status,
                  actions:
                    row.actions.length === 0 ? (
                      <span className="text-foreground-subtle">none</span>
                    ) : (
                      <span className="font-mono text-xs">
                        {row.actions.map((entry) => entry.action).join(', ')}
                      </span>
                    ),
                  decide: !canManage ? null : row.appealStatus === 'under_review' ? (
                    <AppealDecision caseId={row.id} csrfField={<CsrfField />} />
                  ) : (
                    <AppealReview caseId={row.id} csrfField={<CsrfField />} />
                  ),
                },
              }))}
            />
          )
        ) : (
          <ReadNotice reason={appeals.reason} />
        )}
      </Panel>
    </>
  );
}
