/**
 * Notifications ▸ Inbox (`NOT-1`, feature map §32, §40).
 *
 * ## There is no route that reads somebody else's inbox, and this task did not add one
 *
 * `inbox_items` is a per-account mailbox, `GET /me/notifications` is the only
 * reader, and CLAUDE.md's rule is that no module reads another's tables — so a
 * cross-account inbox view would be a new API surface over personal
 * correspondence, justified by nothing anybody has asked for. A support
 * question about one account's notifications is a support-console question, and
 * the dossier is where it belongs.
 *
 * So this screen is about the **channel**: which triggers deliver to an inbox
 * item at all, and whether the delivery path is working, checked against the
 * operator's own mailbox. That is the honest thing a console can show, and it
 * is what somebody asking "did the inbox path survive that deploy" needs.
 *
 * Recorded as PRD §12 rather than papered over.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { operatorInbox, TRIGGERS } from '@/lib/server/notifications';

export const metadata: Metadata = { title: 'Inbox' };

export default async function InboxPage(): Promise<React.JSX.Element> {
  const inbox = await operatorInbox();
  const inboxTriggers = TRIGGERS.filter((definition) => definition.channels.includes('inbox'));

  return (
    <>
      <PageHeader
        title="Inbox"
        description="The in-app notification channel: which triggers deliver to it, and whether the delivery path is working."
      />

      <Panel
        title="Your own inbox"
        description="This operator's mailbox, newest first. There is no route that reads another account's, and this console does not ask for one."
        actions={
          inbox.ok ? (
            <Badge mono size="sm" tone={inbox.data.unread > 0 ? 'warning' : 'neutral'}>
              {`${inbox.data.unread} unread`}
            </Badge>
          ) : undefined
        }
      >
        {inbox.ok ? (
          <DataTable
            caption="Items in the signed-in operator's own in-app inbox, newest first."
            empty="Your inbox is empty. Internal accounts receive account-family notifications and little else, so this is the normal state — it means the channel has nothing to show, not that it is broken."
            columns={[
              { key: 'title', header: 'Title' },
              { key: 'trigger', header: 'Trigger' },
              { key: 'category', header: 'Family', mono: true },
              { key: 'read', header: 'Read' },
              { key: 'at', header: 'Received', mono: true },
            ]}
            rows={[...inbox.data.items].map((item) => ({
              key: item.id,
              cells: {
                title: item.title,
                trigger: (
                  <Link
                    className="text-link underline underline-offset-2 font-mono text-xs"
                    href={
                      `/notifications/templates/${encodeURIComponent(item.templateKey)}` as Route
                    }
                  >
                    {item.templateKey}
                  </Link>
                ),
                category: item.category,
                read:
                  item.readAt === null ? (
                    <Badge mono size="sm" tone="warning">
                      unread
                    </Badge>
                  ) : (
                    <span className="font-mono text-xs">{item.readAt.slice(0, 16)}</span>
                  ),
                at: item.createdAt.slice(0, 16).replace('T', ' '),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={inbox.reason} />
        )}
      </Panel>

      <Panel
        title="What delivers here"
        description="Triggers whose catalogue entry lists `inbox` among its channels. A trigger that does not is never an in-app item, whatever a preference says."
      >
        {inboxTriggers.length === 0 ? (
          <EmptyNotice>No catalogued trigger delivers to the inbox.</EmptyNotice>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {inboxTriggers.map((definition) => (
              <li key={definition.key}>
                <Link
                  className="text-link underline underline-offset-2 font-mono text-xs"
                  href={`/notifications/templates/${encodeURIComponent(definition.key)}` as Route}
                >
                  {definition.key}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Somebody else's inbox">
        <p className="text-sm text-foreground-muted">
          Not from here. An inbox is personal correspondence and there is no cross-account read —
          adding one would be a new API surface over it, for a question the support console already
          answers better: <span className="font-mono">notification_log</span> records <em>every</em>{' '}
          refusal with its reason (suppressed, throttled, capped, opted out, no template, no
          address, out of audience), which is what &ldquo;why did this user not get it?&rdquo;
          actually needs. Items are retained for{' '}
          <span className="font-mono">notification.inbox_retention_days</span>.
        </p>
      </Panel>
    </>
  );
}
