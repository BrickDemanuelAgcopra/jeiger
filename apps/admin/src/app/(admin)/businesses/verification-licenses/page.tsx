/**
 * Businesses ▸ Verification & Licenses (`VER-2`, `BIZ-3`, feature map §7, §40).
 *
 * The review queue for a business proving it is what it says: a registration, a
 * trade licence, an organizer's standing.
 *
 * ## This is not §40's Trust & Safety ▸ Verification
 *
 * That node is `VER-1` — a *person* proving their identity with a selfie and a
 * government ID, reviewed under a different regime with different retention
 * and a different queue. Conflating the two would put a licence review in front
 * of a moderator looking for an identity check. It is built in TASK-074 and the
 * navigation says so.
 *
 * ## The documents are ids, not images
 *
 * `documentMediaIds` points at private media. A screen that inlined them would
 * be rendering somebody's licence into a console page; the media console is
 * where a reviewer opens one, behind its own permission and its own signed URL.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Select } from '@jeiger/ui';
import {
  VERIFICATION_KINDS,
  VERIFICATION_STATUSES,
  type VerificationStatus,
} from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import {
  ExpireVerificationsButton,
  VerificationDecision,
} from '@/components/businesses/verification-decision';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { licenceDetailsFor, listVerifications } from '@/lib/server/businesses';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Verification & Licenses' };

export default async function VerificationLicensesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status =
    VERIFICATION_STATUSES.find((value) => value === one(params['status'])) ?? 'pending';
  const kind = VERIFICATION_KINDS.find((value) => value === one(params['kind']));

  const [session, verifications] = await Promise.all([
    currentSession(),
    listVerifications({
      status: status as VerificationStatus,
      ...(kind === undefined ? {} : { kind }),
    }),
  ]);

  const canVerify = session !== undefined && can(session, 'permission.business.verify');
  // TASK-327 · what each licence request is a licence for, to check against the document.
  const licences = verifications.ok
    ? await licenceDetailsFor(
        verifications.data.items.filter((row) => row.kind === 'license').map((row) => row.id),
      )
    : new Map<string, never>();

  return (
    <>
      <PageHeader
        title="Verification & Licenses"
        description="A business proving it is what it says. Approving writes the badge on the listing in the same transaction, so the badge and the evidence cannot disagree."
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status}
              options={VERIFICATION_STATUSES.map((value) => ({ value, label: value }))}
            />
            <Select
              name="kind"
              label="Kind"
              defaultValue={kind ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...VERIFICATION_KINDS.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      />

      <Panel
        title="Queue"
        description={
          verifications.ok
            ? pageSummary(
                verifications.data.items.length,
                verifications.data.total,
                'verifications',
                'verification',
              )
            : undefined
        }
      >
        {verifications.ok ? (
          <DataTable
            caption="Verifications in the selected state, with their documents, reference and expiry."
            empty={
              status === 'pending'
                ? 'Nothing is waiting. A business submits these from its own dashboard.'
                : `No ${status} verifications.`
            }
            columns={[
              { key: 'kind', header: 'Kind', mono: true },
              { key: 'subject', header: 'Subject' },
              { key: 'documents', header: 'Documents' },
              { key: 'reference', header: 'Reference', mono: true },
              { key: 'expires', header: 'Expires', mono: true },
              { key: 'status', header: 'Status' },
              { key: 'decide', header: '' },
            ]}
            rows={verifications.data.items.map((row) => ({
              key: row.id,
              cells: {
                kind: row.kind,
                subject:
                  row.subjectType === 'business' ? (
                    <Link
                      className="text-link underline underline-offset-2 font-mono text-xs"
                      href={`/businesses/all-pending-claimed/${row.subjectId}` as Route}
                    >
                      {row.subjectId.slice(0, 8)}
                    </Link>
                  ) : (
                    <Link
                      className="text-link underline underline-offset-2 font-mono text-xs"
                      href={`/users/${row.subjectId}` as Route}
                    >
                      {row.subjectId.slice(0, 8)}
                    </Link>
                  ),
                documents: (
                  <span className="flex flex-wrap gap-1.5">
                    {row.documentMediaIds.map((id) => (
                      <Badge key={id} mono size="sm">
                        {id.slice(0, 8)}
                      </Badge>
                    ))}
                  </span>
                ),
                reference: <LicenceCell reference={row.reference} licence={licences.get(row.id)} />,
                expires: row.expiresAt?.slice(0, 10) ?? 'no date',
                status: (
                  <Badge mono size="sm" tone={row.status === 'approved' ? 'success' : 'neutral'}>
                    {row.status}
                  </Badge>
                ),
                decide:
                  canVerify && row.status === 'pending' ? (
                    <VerificationDecision
                      verificationId={row.id}
                      expiresAt={row.expiresAt}
                      csrfField={<CsrfField />}
                    />
                  ) : null,
              },
            }))}
          />
        ) : (
          <ReadNotice reason={verifications.reason} />
        )}
      </Panel>

      {canVerify ? (
        <Panel title="Expiry">
          <ExpireVerificationsButton csrfField={<CsrfField />} />
        </Panel>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.business.read</span> and not{' '}
          <span className="font-mono">permission.business.verify</span>, so this queue is shown and
          offers no decisions.
        </output>
      )}

      <Panel title="Identity verification is a different queue">
        <p className="text-sm text-foreground-muted">
          This is a <em>business</em> proving its registration or licence. A <em>person</em> proving
          their identity — <span className="font-mono">VER-1</span>&rsquo;s selfie and government ID
          — is reviewed under a different regime, with different retention and a different desk. It
          is <span className="font-mono">Trust &amp; Safety ▸ Verification</span>, built in
          TASK-074; the navigation says so rather than pointing at this screen.
        </p>
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}

/**
 * TASK-327 · the reference, and for a licence what it is a licence for. A
 * reviewer approves a badge customers will read these fields behind, so they
 * are beside the number rather than a click away.
 */
function LicenceCell({
  reference,
  licence,
}: {
  readonly reference: string | null;
  readonly licence: { trade: string; issuingAuthority: string; region: string } | undefined;
}): React.JSX.Element {
  if (licence === undefined) return <>{reference ?? '—'}</>;
  return (
    <span className="flex flex-col gap-0.5" data-testid="licence-details">
      <span>{reference ?? '—'}</span>
      <span className="font-sans text-xs text-foreground-muted">
        {licence.trade} · {licence.issuingAuthority} · {licence.region}
      </span>
    </span>
  );
}
