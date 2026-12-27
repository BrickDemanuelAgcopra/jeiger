'use client';

import { useActionState, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button, NotificationRow } from '@jeiger/ui';
import { isDashboardPath, type InboxItem } from '@jeiger/contracts';

import { markAllNotificationsRead, markNotificationRead } from '@/actions/notification.actions';
import { useChatStream } from '@/components/messaging/use-chat-stream';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { glassPanel } from '@/lib/glass';

export interface InboxListProps {
  readonly initial: readonly InboxItem[];
  readonly unread: number;
  readonly csrf: string;
}

/**
 * The in-app inbox — `NOT-1`, feature map §32.
 *
 * ## New items arrive over the same stream as messages
 *
 * `/ws/notifications` emits `inbox:new` to the account's own room, and the
 * relay forwards it down the one `EventSource` the page already holds. Two
 * streams would be two of the browser's six per-origin connections for no gain.
 *
 * ## The link is `linkWeb`, built by the server
 *
 * A template's `deep_link_tpl` is rendered and validated against an allow-list
 * by `buildDeepLinks` before it is stored on the row — twice, because
 * Handlebars runs in between and "rendering is where a path stops being
 * trusted". This component does not construct a URL from an item's fields.
 */
export function InboxList({ initial, unread, csrf }: InboxListProps): React.JSX.Element {
  const t = useTranslations('notifications');
  const [items, setItems] = useState<readonly InboxItem[]>(initial);
  const [count, setCount] = useState(unread);
  const [markResult, markAction] = useActionState(markNotificationRead, undefined);
  const [allResult, markAllAction, markingAll] = useActionState(
    markAllNotificationsRead,
    undefined,
  );

  useChatStream({
    onInboxItem: (item) => {
      setItems((current) =>
        current.some((entry) => entry.id === item.id) ? current : [item, ...current],
      );
    },
    onUnreadCount: setCount,
  });

  if (items.length === 0) {
    return <p className={glassPanel('type-body-sm text-foreground-muted p-4')}>{t('empty')}</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p aria-live="polite" className="type-body-sm text-foreground-muted">
          {t('unreadCount', { count })}
        </p>

        <form action={markAllAction}>
          <CsrfField token={csrf} />
          <Button type="submit" size="sm" variant="secondary" disabled={markingAll || count === 0}>
            {markingAll ? t('marking') : t('markAll')}
          </Button>
        </form>
      </div>

      <FormError result={markResult} />
      <FormError result={allResult} />

      <ul className={glassPanel('flex flex-col gap-2 p-2')}>
        {items.map((item) => (
          <NotificationRow
            key={item.id}
            title={item.title}
            body={item.body}
            receivedAt={formatWhen(item.createdAt)}
            receivedAtIso={item.createdAt}
            read={item.readAt !== null}
            unreadLabel={t('unread')}
            category={t(`families.${item.category}` as never)}
            {...linkOf(item.linkWeb)}
            actions={
              item.readAt === null ? (
                <form
                  action={(form: FormData) => {
                    setItems((current) =>
                      current.map((entry) =>
                        entry.id === item.id
                          ? { ...entry, readAt: new Date().toISOString() }
                          : entry,
                      ),
                    );
                    setCount((value) => Math.max(0, value - 1));
                    markAction(form);
                  }}
                >
                  <CsrfField token={csrf} />
                  <input type="hidden" name="id" value={item.id} />
                  <Button
                    type="submit"
                    size="sm"
                    variant="ghost"
                    aria-label={t('markOne', { title: item.title })}
                  >
                    {t('mark')}
                  </Button>
                </form>
              ) : undefined
            }
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * A row's link. A business alert's path is served by the dashboard, on another
 * origin, so it is a plain link: `next/link` would prefetch it as a page of
 * this app and find none (TASK-309).
 */
function linkOf(url: string | null): { href?: string; linkComponent?: typeof Link } {
  if (url === null) return {};
  const href = pathOf(url);
  return isDashboardPath(href) ? { href } : { href, linkComponent: Link };
}

/**
 * The path part of a deep link, for `next/link`.
 *
 * `linkWeb` is a full `https://jeiger.com/…` URL because the same row is
 * rendered into an email, where a relative path means nothing. In the app the
 * path is what soft-navigates; a full URL to this same origin would be a hard
 * navigation. A link to another origin is returned whole and left to the
 * browser — it will not be one, because `buildDeepLinks` validated the path,
 * but a function that assumed so would be the place that stopped being true.
 */
function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
