/**
 * Content ▸ Talk (`SOC-4`, feature map §19 "Forum admin, taxonomy,
 * moderation", §40 · P88f over P88b's `/admin/forum`).
 *
 * §19's Super Admin column in three panels:
 *
 * - **Moderation** — every thread on every board, in every status unless
 *   narrowed, with remove (a tombstone and its reason) and lock. `removed` is
 *   the appeal list and `deleted` is what an author withdrew; a moderator
 *   reading a complaint needs both, so nothing is hidden by default.
 * - **Taxonomy** — which categories and cities hold threads, and how many.
 *   Read-only: the forum files threads under the platform's own vocabulary
 *   (PRD §12 q696), edited where it always was.
 * - **Forum admin** — the `forum.*` rows and the `talk_forum` switch, resolved
 *   and **explained, not edited**: each has an audited editor already, which is
 *   what `GET /admin/forum/settings` says by naming them.
 *
 * Every route asks `permission.content.moderate` — the Content Moderator's and
 * the Community Manager's — so the page and its decisions ask one permission,
 * as Q&A and Business Posts do.
 *
 * ## There is no organizer-side queue to mirror
 *
 * §19's Business/Organizer column is "—". Reports on a thread or a reply file
 * with Trust & Safety as `talk_post` and nowhere else (P88b); this console and a
 * `trust.action` `remove_content` are the two ways a post comes down.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';
import { COMMUNITY_POST_STATUSES, type CommunityPostStatus } from '@jeiger/contracts';
import { Button, Select } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { FlagStates } from '@/components/dating/rule-panels';
import { SettingsScreen } from '@/components/config/settings-screen';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { TalkThreadRow } from '@/components/talk/talk-rows';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { TALK_PAGE_SIZE, forumSettings, forumTaxonomy, listForumThreads } from '@/lib/server/forum';
import { currentSession } from '@/lib/server/roles';
import {
  TALK_CONSOLE,
  TALK_EDITOR_OF,
  TALK_MODERATE,
  TALK_OUTCOME_COPY,
  TALK_PATH,
  TALK_RULE_EDITORS,
  toTalkOutcome,
} from '@/lib/talk-console';

export const metadata: Metadata = { title: 'Talk' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export default async function TalkPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined =>
    typeof params[name] === 'string' ? params[name] : undefined;

  const status = COMMUNITY_POST_STATUSES.find((value) => value === pick('status'));
  // A hand-edited id narrows nothing rather than reaching the API to be refused.
  const cityId = UUID.test(pick('cityId') ?? '') ? pick('cityId') : undefined;
  const categoryId = UUID.test(pick('categoryId') ?? '') ? pick('categoryId') : undefined;
  const offset = toOffset(pick('offset'));

  const [session, page, taxonomy, settings, config, flags] = await Promise.all([
    currentSession(),
    listForumThreads({
      ...(status === undefined ? {} : { status: [status] }),
      cityId,
      categoryId,
      offset,
    }),
    forumTaxonomy(),
    forumSettings(),
    listConfig(),
    listFlags(),
  ]);

  const canModerate = session !== undefined && can(session, TALK_MODERATE);
  const canEditConfig = session !== undefined && can(session, 'permission.config.edit');
  const done = toTalkOutcome(pick('done'));
  const here = href({ status, cityId, categoryId, offset });

  const cityNames = new Map(
    taxonomy.ok ? taxonomy.data.cities.map((entry) => [entry.id, entry.name]) : [],
  );
  const categoryNames = new Map(
    taxonomy.ok ? taxonomy.data.categories.map((entry) => [entry.id, entry.name]) : [],
  );

  return (
    <>
      <PageHeader
        title="Talk"
        description="The platform-wide forum: threads filed under a city and a category, and their replies. Removing one keeps the row and its reason — an appeal has to point at something — and a thread that comes down leaves its replies standing. Reports go to Trust & Safety as talk_post; there is no organizer-side queue."
      />

      {done === undefined ? null : (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="talk-done"
        >
          {TALK_OUTCOME_COPY[done]}
        </output>
      )}

      <Panel
        title="Threads"
        description={
          page.ok
            ? pageSummary(page.data.items.length, page.data.total, 'threads on this page')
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
            <Select
              name="cityId"
              label="City"
              defaultValue={cityId ?? ''}
              options={[
                { value: '', label: 'Every city' },
                ...(taxonomy.ok ? taxonomy.data.cities : []).map((entry) => ({
                  value: entry.id,
                  label: entry.name ?? `(unresolved) ${entry.id.slice(0, 8)}`,
                })),
              ]}
            />
            <Select
              name="categoryId"
              label="Category"
              defaultValue={categoryId ?? ''}
              options={[
                { value: '', label: 'Every category' },
                ...(taxonomy.ok ? taxonomy.data.categories : []).map((entry) => ({
                  value: entry.id,
                  label: entry.name ?? `(unresolved) ${entry.id.slice(0, 8)}`,
                })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      >
        {page.ok ? (
          page.data.items.length === 0 ? (
            <EmptyNotice>
              {status === undefined && cityId === undefined && categoryId === undefined
                ? 'Nobody has started a thread yet. Talk ships behind the talk_forum switch, which seeds off, so an empty board is the normal state until somebody turns it on.'
                : 'No thread matched that filter.'}
            </EmptyNotice>
          ) : (
            <div>
              {page.data.items.map((thread) => (
                <TalkThreadRow
                  key={thread.id}
                  thread={thread}
                  place={{
                    city: cityNames.get(thread.cityId) ?? null,
                    category: categoryNames.get(thread.categoryId) ?? null,
                  }}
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
                href={href({
                  status,
                  cityId,
                  categoryId,
                  offset: Math.max(0, offset - TALK_PAGE_SIZE),
                })}
                className="underline underline-offset-4"
              >
                Previous
              </Link>
            ) : null}
            {page.data.total > offset + page.data.items.length ? (
              <Link
                href={href({ status, cityId, categoryId, offset: offset + TALK_PAGE_SIZE })}
                className="underline underline-offset-4"
              >
                Next
              </Link>
            ) : null}
          </p>
        ) : null}
      </Panel>

      <Panel
        title="Taxonomy"
        description="The categories and cities threads are filed under, with how many published threads each holds. The forum has no vocabulary of its own; an unresolved name is a category or city that has since been removed."
      >
        {taxonomy.ok ? (
          <div className="grid gap-6 sm:grid-cols-2" data-testid="talk-taxonomy">
            <TaxonomyList
              heading="Cities"
              entries={taxonomy.data.cities}
              editor={TALK_RULE_EDITORS.cities}
              editorLabel="Locations ▸ Cities"
            />
            <TaxonomyList
              heading="Categories"
              entries={taxonomy.data.categories}
              editor={TALK_RULE_EDITORS.categories}
              editorLabel="Businesses ▸ Categories"
            />
          </div>
        ) : (
          <ReadNotice reason={taxonomy.reason} />
        )}
      </Panel>

      <Panel
        title="Limits, ordering and the switch"
        description="§19's forum admin, resolved. Every value is a config row or a flag with an audited editor already, so this page shows them and links to it."
      >
        {settings.ok ? (
          <dl
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pb-4 text-sm"
            data-testid="talk-settings"
          >
            <dt className="text-foreground-muted">Threads per person per day</dt>
            <dd className="font-mono">{settings.data.limits.threadsPerDay}</dd>
            <dt className="text-foreground-muted">Replies per person per day</dt>
            <dd className="font-mono">{settings.data.limits.repliesPerDay}</dd>
            <dt className="text-foreground-muted">Longest title · body · reply</dt>
            <dd className="font-mono">
              {settings.data.limits.titleMax} · {settings.data.limits.bodyMax} ·{' '}
              {settings.data.limits.replyMax}
            </dd>
            <dt className="text-foreground-muted">Board order</dt>
            <dd className="font-mono">{settings.data.defaultSort}</dd>
            <dt className="text-foreground-muted">Edited at</dt>
            <dd>
              {Object.keys(settings.data.editors)
                .map((name) => [name, TALK_EDITOR_OF[name]] as const)
                .map(([name, editor]) =>
                  editor === undefined ? (
                    <span key={name} className="mr-3 font-mono">
                      {name}
                    </span>
                  ) : (
                    <Link
                      key={name}
                      href={TALK_RULE_EDITORS[editor] as Route}
                      className="mr-3 font-mono underline underline-offset-4"
                    >
                      {name}
                    </Link>
                  ),
                )}
            </dd>
          </dl>
        ) : (
          <ReadNotice reason={settings.reason} />
        )}

        <p className="pb-4 text-sm text-foreground-muted">
          The switch stops new threads and replies only: reading, editing, withdrawing and reporting
          carry on, and nothing here is hidden when it is off. §29 sells no forum tier, so no plan
          or entitlement gates Talk.
        </p>

        <SettingsScreen
          settings={config}
          canEdit={canEditConfig}
          keys={TALK_CONSOLE.keys}
          emptyMessage="None of these keys is catalogued, which means the config seed has not been run against this database."
        />

        <FlagStates flags={TALK_CONSOLE.flags} result={flags} />
      </Panel>
    </>
  );
}

function TaxonomyList({
  heading,
  entries,
  editor,
  editorLabel,
}: {
  readonly heading: string;
  readonly entries: readonly { id: string; name: string | null; threads: number }[];
  readonly editor: string;
  readonly editorLabel: string;
}): React.JSX.Element {
  return (
    <section className="space-y-2 text-sm">
      <h3 className="font-semibold">{heading}</h3>
      {entries.length === 0 ? (
        <p className="text-foreground-muted">None holds a thread yet.</p>
      ) : (
        <ul className="space-y-1">
          {entries.map((entry) => (
            <li key={entry.id} className="flex justify-between gap-4">
              <span>
                {entry.name ?? (
                  <span className="text-warning">
                    No longer resolves <span className="font-mono">{entry.id}</span>
                  </span>
                )}
              </span>
              <span className="font-mono">{entry.threads}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-foreground-muted">
        Edited at{' '}
        <Link href={editor as Route} className="underline underline-offset-4">
          {editorLabel}
        </Link>
        .
      </p>
    </section>
  );
}

function href(query: {
  status: CommunityPostStatus | undefined;
  cityId: string | undefined;
  categoryId: string | undefined;
  offset: number;
}): Route {
  const params = new URLSearchParams();
  if (query.status !== undefined) params.set('status', query.status);
  if (query.cityId !== undefined) params.set('cityId', query.cityId);
  if (query.categoryId !== undefined) params.set('categoryId', query.categoryId);
  if (query.offset > 0) params.set('offset', String(query.offset));
  return (params.size === 0 ? TALK_PATH : `${TALK_PATH}?${params.toString()}`) as Route;
}

function toOffset(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}
