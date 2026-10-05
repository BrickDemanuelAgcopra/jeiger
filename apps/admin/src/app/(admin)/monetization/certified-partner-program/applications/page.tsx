/**
 * Certified Partner Program ▸ applications and members (TASK-106f · `MON-3`):
 * every certification by program and state, newest first, over
 * `GET /admin/certifications` (a keyset page). The filters are a GET form, so
 * a queue is a link (`?state=applied`) and works without script.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button } from '@jeiger/ui';
import { CERTIFICATION_STATES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  APPLICATIONS_PATH,
  CERTIFICATION_STATE_TONES,
  CPP_PATH,
  applicationFilterOf,
  applicationPath,
  instantText,
} from '@/lib/certified-partner-consoles';
import { listCertifications, listPrograms } from '@/lib/server/certified-partners';

export const metadata: Metadata = { title: 'Applications and members' };

export default async function ApplicationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const filter = applicationFilterOf(await searchParams);
  const [programs, page] = await Promise.all([listPrograms(), listCertifications(filter)]);
  const kept = { programId: filter.programId, state: filter.state };

  return (
    <>
      <PageHeader
        title="Applications and members"
        description="A business applies to a program; a review starts, audits are recorded, and the business is certified or rejected. A member can be suspended, reinstated or revoked, and withdraws on its own."
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={CPP_PATH as Route}>
          Back to the Certified Partner Program
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={APPLICATIONS_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter applications"
        >
          <div className="grid gap-1.5">
            <label htmlFor="filter-program" className="type-caption text-foreground-muted">
              Program
            </label>
            <select
              id="filter-program"
              name="programId"
              defaultValue={filter.programId ?? ''}
              className="h-9 rounded-card border border-border bg-surface px-2 text-sm"
            >
              <option value="">every program</option>
              {programs.ok
                ? programs.data.map((program) => (
                    <option key={program.id} value={program.id}>
                      {program.name}
                    </option>
                  ))
                : null}
            </select>
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="filter-state" className="type-caption text-foreground-muted">
              State
            </label>
            <select
              id="filter-state"
              name="state"
              defaultValue={filter.state ?? ''}
              className="h-9 rounded-card border border-border bg-surface px-2 text-sm"
            >
              <option value="">every state</option>
              {CERTIFICATION_STATES.map((state) => (
                <option key={state} value={state}>
                  {state}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
      </Panel>

      <Panel title="Applications" description="Newest first. GET /admin/certifications.">
        {page.ok ? (
          <>
            <DataTable
              caption="Applications and members, newest first"
              columns={[
                { key: 'business', header: 'Business', mono: true },
                { key: 'program', header: 'Program' },
                { key: 'state', header: 'State' },
                { key: 'billing', header: 'Billing' },
                { key: 'audits', header: 'Audits', numeric: true },
                { key: 'applied', header: 'Applied', mono: true },
              ]}
              rows={page.data.items.map((certification) => ({
                key: certification.id,
                cells: {
                  business: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={applicationPath(certification.id) as Route}
                      aria-label={`Application ${certification.id} from business ${certification.businessId}`}
                    >
                      {certification.businessId}
                    </Link>
                  ),
                  program: certification.programName,
                  state: (
                    <Badge size="sm" mono tone={CERTIFICATION_STATE_TONES[certification.state]}>
                      {certification.state}
                    </Badge>
                  ),
                  billing:
                    certification.billingStatus === 'past_due' ? (
                      <Badge size="sm" mono tone="danger">
                        past due
                      </Badge>
                    ) : (
                      'current'
                    ),
                  audits: certification.audits.length,
                  applied: instantText(certification.appliedAt),
                },
              }))}
              empty="Nothing matches. A business applies from its dashboard."
            />
            <KeysetPager
              path={APPLICATIONS_PATH}
              filter={kept}
              after={filter.after}
              nextAfter={page.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>
    </>
  );
}
