/**
 * The two states every gated section shares: refused, and not built yet.
 *
 * ## A refusal names the permission
 *
 * "You do not have access" tells somebody nothing they can act on. Naming
 * `permission.business.edit` tells their Owner exactly what to grant, and it is
 * the same string the API refuses with — so a support conversation about it has
 * one vocabulary rather than two.
 *
 * This is drawn when somebody reaches a section's URL directly. The sidebar
 * does not link to it at all, which is the ordinary path; this is the one a
 * bookmark or a pasted link takes.
 *
 * ## "Planned" names the task
 *
 * The same posture `apps/admin` takes. A business owner who cannot find Ads
 * needs to know it is coming rather than to conclude the dashboard is broken,
 * and `TASK-093` is something they can be told — while "coming soon" is the
 * same sentence for every unbuilt section.
 */

import { getTranslations } from 'next-intl/server';
import type { PermissionKey } from '@jeiger/contracts';

import { glass } from '@/components/glass';
import type { NavTask } from '@/lib/nav';

export async function PermissionRequired({
  permission,
}: {
  readonly permission: PermissionKey;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('errors');

  return (
    <section className={glass('items-start gap-3 p-6')}>
      <h1 className="type-h2">{t('forbidden', { permission })}</h1>
      <p className="max-w-2xl text-sm text-foreground-muted">
        Ask whoever manages this listing’s team to grant it. It takes effect on your next request,
        not on your next sign-in.
      </p>
    </section>
  );
}

export async function PlannedSection({
  title,
  task,
}: {
  readonly title: string;
  readonly task: NavTask;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('planned');

  return (
    <section className={glass('items-start gap-3 p-6')}>
      <h1 className="type-h2">{title}</h1>
      <p className="max-w-2xl text-sm text-foreground-muted">{t('title')}</p>
      <p className="max-w-2xl text-sm text-foreground-muted">{t('body', { task })}</p>
    </section>
  );
}
