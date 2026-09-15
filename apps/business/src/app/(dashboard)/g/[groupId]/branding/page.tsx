/**
 * Branding — the cover image and albums (feature map §10 "cover … albums").
 *
 * **A placeholder, and it says so.** The API side exists: `group` is a media
 * owner (`GroupMediaOwnerContributor`) and `coverMediaId` is a field `PATCH
 * /groups/:id` accepts. What does not exist yet is the upload screen, and this
 * task's scope names branding as a placeholder. A page that says what is coming
 * is better than a missing section an organizer concludes is broken — the same
 * posture the listing console's planned sections take. PRD §12 records which
 * prompt picks it up.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { gateGroup } from '@/components/groups/group-gate';
import { PageHeader, Panel } from '@/components/panel';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.branding');
  return { title: t('title') };
}

export default async function GroupBrandingPage({
  params,
}: {
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const gate = await gateGroup(groupId, 'permission.group.edit');
  if (!gate.ok) return gate.page;

  const t = await getTranslations('groups.branding');

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('cover')}>
        <p className="text-sm text-foreground-muted">{t('placeholder')}</p>
      </Panel>
      <Panel title={t('albums')}>
        <p className="text-sm text-foreground-muted">{t('placeholder')}</p>
      </Panel>
    </>
  );
}
