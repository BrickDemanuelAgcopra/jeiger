/**
 * `/groups/:slug/members` — the member directory (`GRP-2`, feature map §10
 * "member directory", "custom titles").
 *
 * ## Hidden means hidden
 *
 * A private group that hides its member list answers this read with a 404 to an
 * outsider, and says so in `hiddenForViewer` first — so the page renders the
 * notice without asking. It never renders an empty list, which would read as
 * "nobody has joined".
 *
 * Names come from `PROFILE_NAMES` on the API; a person without one is shown as
 * "A member". Roles are shown by their label — Primary Organizer, Event Host —
 * because a member deciding whom to ask needs to know who runs the group. Join
 * answers never reach this page: the API sends them only to a caller holding
 * `permission.membership.manage`, and that caller's screen is the console.
 */

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { HiddenSection } from '@/components/groups/group-tabs';
import { groupTabHref, isHidden, roleMessageKey } from '@/lib/group-view';
import { GROUP_PAGE_SIZE, groupMembers, loadGroupPage } from '@/lib/server/groups';

export default async function GroupMembersPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: Promise<{ offset?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const [{ slug }, query, t] = await Promise.all([params, searchParams, getTranslations('groups')]);

  const page = await loadGroupPage(slug);
  if (page === null) notFound();
  const { group } = page;

  if (isHidden(group, 'member_list')) {
    return <HiddenSection>{t('hidden.member_list')}</HiddenSection>;
  }

  const offset = Math.max(
    0,
    Number.parseInt(typeof query.offset === 'string' ? query.offset : '0', 10) || 0,
  );
  const members = await groupMembers(group.id, offset);
  if (members === null) return <HiddenSection>{t('hidden.member_list')}</HiddenSection>;
  if (members === 'sign_in') {
    return (
      <p className="text-sm text-foreground-muted">
        <Link
          href={`/login?next=${encodeURIComponent(groupTabHref(group.slug, 'members'))}`}
          className="underline underline-offset-4"
        >
          {t('members.signIn')}
        </Link>
      </p>
    );
  }

  const base = groupTabHref(group.slug, 'members');

  return (
    <section aria-labelledby="members-heading" className="flex flex-col gap-4">
      <h2 id="members-heading" className="type-h3">
        {t('members.heading', { count: members.total })}
      </h2>

      {members.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('members.none')}</p>
      ) : (
        <ul className={glassPanel('flex flex-col divide-y divide-border px-4')}>
          {members.items.map((member) => (
            <li key={member.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="flex min-w-0 flex-col">
                <span className="font-medium">{member.displayName ?? t('members.unnamed')}</span>
                {member.customTitle === null ? null : (
                  <span className="text-sm text-foreground-muted">{member.customTitle}</span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {member.roles.map((role) => {
                  const key = roleMessageKey(role);
                  return key === null ? null : (
                    <Badge key={role} size="sm" tone="ember">
                      {t(`roles.${key}`)}
                    </Badge>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      )}

      <nav aria-label={t('members.pages')} className="flex gap-4 text-sm">
        {offset > 0 ? (
          <Link
            href={`${base}?offset=${Math.max(0, offset - GROUP_PAGE_SIZE)}`}
            className="underline underline-offset-4"
          >
            {t('previous')}
          </Link>
        ) : null}
        {offset + members.items.length < members.total ? (
          <Link
            href={`${base}?offset=${offset + GROUP_PAGE_SIZE}`}
            className="underline underline-offset-4"
          >
            {t('next')}
          </Link>
        ) : null}
      </nav>
    </section>
  );
}
