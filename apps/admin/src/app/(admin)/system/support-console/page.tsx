/**
 * System ▸ Support Console (feature map §38 "Customer support console", §40).
 *
 * ## It is a registry, not a service that reads nine tables
 *
 * §38 lists nine kinds of thing an agent needs — account, verification,
 * subscription and entitlement status, device, login and location history,
 * moderation history, appeals, refunds, data requests, and a restricted
 * conversation viewer. Each is owned by whichever module holds the rows, and
 * each registers itself; `GET /admin/support/users/:id` assembles the dossier
 * from whatever registered.
 *
 * The consequence worth stating on this page: **a panel missing here means the
 * owning module is not loaded, not that the customer has no history.** The
 * dossier says which of the two it is, per panel, and the console renders that
 * distinction rather than flattening it — see `components/support/dossier-
 * panels.tsx`.
 *
 * ## Conversations are deliberately not fetched
 *
 * `/admin/support/users/:id/conversations` is gated at
 * `permission.user.impersonate` rather than `permission.user.read`, because
 * reading somebody's private messages is the same order of intrusion as acting
 * as them. Fetching it with the dossier would read every subject's threads on
 * every page view, and "was it opened?" is exactly the question an audit of a
 * privacy complaint asks.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DossierPanels } from '@/components/support/dossier-panels';
import { UserSearch } from '@/components/users/user-search';
import { findUser } from '@/lib/server/users';
import { supportDossier } from '@/lib/server/support';

export const metadata: Metadata = { title: 'Support Console' };

export default async function SupportConsolePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const userId = single(params['userId']);
  const term = single(params['q']);

  /*
   * Two ways in: a `userId` from a link (the account page sends one) or a
   * search term typed here. The lookup resolves the term to an id first,
   * because the dossier route takes an id and the blind index is the only way
   * an address becomes one.
   */
  const found = term === undefined ? undefined : await findUser(term);
  const resolved = userId ?? (found?.ok === true ? found.data.id : undefined);
  const dossier = resolved === undefined ? undefined : await supportDossier(resolved);

  return (
    <>
      <PageHeader
        title="Support Console"
        description="Everything §38 lists about one account, assembled from the modules that own the rows."
      />

      <Panel title="Subject">
        <UserSearch term={term} />
        {term !== undefined && resolved === undefined ? (
          <div className="mt-4">
            <EmptyNotice>
              No account matches that. An address or number has to match exactly — the lookup goes
              through a blind index.
            </EmptyNotice>
          </div>
        ) : null}
        {resolved === undefined ? null : (
          <p className="mt-4 text-sm">
            <Link
              className="text-link underline underline-offset-2"
              href={`/users/${resolved}` as Route}
            >
              Open this account&rsquo;s page
            </Link>{' '}
            <span className="font-mono text-xs text-foreground-muted">{resolved}</span>
          </p>
        )}
      </Panel>

      {dossier === undefined ? (
        <Panel title="Dossier">
          <EmptyNotice>Find an account to see its dossier.</EmptyNotice>
        </Panel>
      ) : (
        <Panel
          title="Dossier"
          description="A panel marked unavailable says why. The three reasons are different facts and an agent must not confuse them."
        >
          {dossier.ok ? (
            <DossierPanels dossier={dossier.data} />
          ) : (
            <ReadNotice reason={dossier.reason} />
          )}
        </Panel>
      )}
    </>
  );
}

function single(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.length === 0 ? undefined : value;
}
