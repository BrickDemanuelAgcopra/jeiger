/**
 * "Your groups" on the picker (P51 · feature map §10 Business/Organizer column).
 *
 * The dashboard opened on listings only until P51; an organizer who runs a
 * group now sees it beside them, with its approval status — the one fact about
 * a new group its organizer keeps coming back to check — and a way to create
 * another. The create link is always there: whether this account may create a
 * group is `groups.max`, which the API decides when the form is sent (q219).
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { Badge, Button, Card, CardContent } from '@jeiger/ui';
import type { MyGroup } from '@jeiger/contracts';

import { groupConsolePath, NEW_GROUP_PATH } from '@/lib/group-nav';

export async function GroupList({
  groups,
}: {
  readonly groups: readonly MyGroup[];
}): Promise<React.JSX.Element> {
  const t = await getTranslations('groups');

  return (
    <section aria-labelledby="your-groups" className="space-y-3 border-t border-border pt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="your-groups" className="type-h3">
          {t('picker.title')}
        </h2>
        <Button asChild variant="secondary">
          <Link href={NEW_GROUP_PATH as Route}>{t('picker.create')}</Link>
        </Button>
      </div>

      {groups.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('picker.empty')}</p>
      ) : (
        <ul className="space-y-3">
          {groups.map((group) => (
            <li key={group.id}>
              <Card variant="outline">
                <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
                  <div className="min-w-0 space-y-1">
                    <Link
                      href={groupConsolePath(group.id) as Route}
                      className="type-title text-link underline underline-offset-2"
                    >
                      {group.name}
                    </Link>
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <Badge size="sm" tone={group.status === 'approved' ? 'success' : 'warning'}>
                        {t(`status.${group.status}`)}
                      </Badge>
                      <Badge size="sm" tone="neutral">
                        {t('memberCount', { count: group.memberCount })}
                      </Badge>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    {group.roles.map((role) => (
                      <Badge key={role} mono size="sm" tone="neutral">
                        {role}
                      </Badge>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
