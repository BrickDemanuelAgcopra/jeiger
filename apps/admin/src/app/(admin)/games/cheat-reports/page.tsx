/**
 * Games ▸ Cheat Reports (`RPS-6`, `RPS-7`; feature map §13 "Cheat detection",
 * §31, §40; P64).
 *
 * The feed the nightly scan writes: one row per (game, player, kind), with the
 * Trust & Safety case it was filed to. Read-only, deliberately — the decision
 * is the case's, on the moderation queue, with its own actor and audit. A row
 * with no case is a filing that failed and is shown as exactly that.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Button, Input, Select } from '@jeiger/ui';
import { RPS_CHEAT_KINDS, type RpsCheatKind } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { listCheatReports } from '@/lib/server/games';

export const metadata: Metadata = { title: 'Cheat Reports' };

const COLUMNS = [
  { key: 'detected', header: 'Detected', mono: true },
  { key: 'kind', header: 'Finding' },
  { key: 'detail', header: 'What the log shows' },
  { key: 'user', header: 'Account', mono: true },
  { key: 'game', header: 'Game', mono: true },
  { key: 'case', header: 'Case', mono: true },
] as const;

const KIND_LABEL: Readonly<Record<RpsCheatKind, string>> = {
  mismatched_reveal: 'Mismatched reveal',
  timing_anomaly: 'Timing anomaly',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export default async function CheatReportsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const kind = RPS_CHEAT_KINDS.find((value) => value === one(params['kind']));
  const userId = one(params['userId']);
  const validUser = userId !== undefined && UUID.test(userId) ? userId : undefined;

  const reports = await listCheatReports({ kind, userId: validUser });

  return (
    <>
      <PageHeader
        title="Cheat Reports"
        description="What the nightly scan found in the append-only game log: a reveal whose hash did not match its commit, or commits landing faster after a window opened than rps.cheat_rules allows, in enough cycles to be a pattern. Each finding is a case for Trust & Safety; nothing here decides anything."
      />

      <Panel
        title="Findings"
        description={
          reports.ok
            ? pageSummary(reports.data.items.length, reports.data.total, 'findings on this page')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="kind"
              label="Finding"
              defaultValue={kind ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...RPS_CHEAT_KINDS.map((value) => ({ value, label: KIND_LABEL[value] })),
              ]}
            />
            <Input name="userId" label="Account id" defaultValue={userId ?? ''} />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {reports.ok ? (
          <DataTable
            caption="Cheat findings, newest first, with the case each was filed to"
            columns={COLUMNS}
            rows={reports.data.items.map((report) => ({
              key: report.id,
              cells: {
                detected: report.detectedAt,
                kind: KIND_LABEL[report.kind],
                detail: report.detail,
                user: report.userId,
                game: report.gameId,
                case:
                  report.caseId === null ? (
                    <span className="text-foreground-muted">not filed</span>
                  ) : (
                    <Link
                      href={`/trust-safety/moderation-queue/${encodeURIComponent(report.caseId)}`}
                      className="underline"
                    >
                      {report.caseId}
                    </Link>
                  ),
              },
            }))}
            empty={
              kind === undefined && validUser === undefined
                ? 'The scan has found nothing.'
                : 'No finding matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={reports.reason} />
        )}
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
