/**
 * Restaurants ▸ Kiosks (`RST-1`; feature map §22 row "Kiosk": "device
 * entitlement, languages"; P95 · TASK-095).
 *
 * `GET /admin/restaurant/kiosks` — the host-stand devices restaurants have
 * registered. A kiosk is a device, not a person: it authenticates with its own
 * token and the restaurant's `kiosk` entitlement is re-asked on every request
 * (P81a), so revoking one is the restaurant's act. The full kiosk — device
 * entitlement, languages beyond one `locale`, host sync — is TASK-097b's.
 */

import type { Metadata } from 'next';
import { Badge } from '@jeiger/ui';

import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import { listKiosks, RESTAURANT_PAGE_SIZE } from '@/lib/server/restaurant';

export const metadata: Metadata = { title: 'Kiosks' };

const PATH = '/restaurants/kiosks';

export default async function KiosksPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const offset = offsetOf(one((await searchParams)['offset']));
  const kiosks = await listKiosks(offset);

  return (
    <>
      <PageHeader
        title="Kiosks"
        description="Host-stand devices restaurants have registered for walk-ins. Read-only: a kiosk is revoked by its restaurant."
      />
      <Panel
        title="Registered kiosks"
        description={
          kiosks.ok ? pageSummary(kiosks.data.items.length, kiosks.data.total, 'kiosks') : undefined
        }
      >
        {kiosks.ok ? (
          <>
            <DataTable
              caption="Registered kiosks, newest first"
              empty="No restaurant has registered a kiosk."
              columns={[
                { key: 'name', header: 'Name' },
                { key: 'business', header: 'Restaurant', mono: true },
                { key: 'locale', header: 'Language', mono: true },
                { key: 'state', header: 'State' },
                { key: 'seen', header: 'Last seen (UTC)', mono: true },
              ]}
              rows={kiosks.data.items.map((kiosk) => ({
                key: kiosk.id,
                cells: {
                  name: kiosk.name,
                  business: kiosk.businessId,
                  locale: kiosk.locale,
                  state:
                    kiosk.revokedAt !== null ? (
                      <span className="text-foreground-subtle">revoked</span>
                    ) : kiosk.active ? (
                      <Badge size="sm">active</Badge>
                    ) : (
                      <span className="text-foreground-subtle">inactive</span>
                    ),
                  seen: kiosk.lastSeenAt?.slice(0, 16).replace('T', ' ') ?? <Dash />,
                },
              }))}
            />
            <Pager
              path={PATH}
              params={{}}
              offset={offset}
              shown={kiosks.data.items.length}
              total={kiosks.data.total}
              pageSize={RESTAURANT_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={kiosks.reason} />
        )}
      </Panel>
      <Panel title="What a kiosk needs">
        <p className="text-sm text-foreground-muted">
          A restaurant may register kiosks while its plan grants <Key>kiosk</Key> (
          <EditorLink href="/subscriptions/entitlements">Subscriptions ▸ Entitlements</EditorLink>),
          asked again on every request the device makes — so a lapsed plan stops its kiosks at once
          without anybody revoking them. Each kiosk speaks one language. The full kiosk is
          TASK-097b.
        </p>
      </Panel>
    </>
  );
}
