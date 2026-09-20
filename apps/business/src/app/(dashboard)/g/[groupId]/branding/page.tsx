/**
 * A group's Branding screen (P82b · `PAGE-1`; feature map §25 row 4).
 *
 * Replaces the placeholder that named this task. Two fields, because §25's row
 * reads "logo, header, name, description, website & social links" and **P42
 * built four of the six** — and those four are not plan-gated, since a group
 * with no plan still has a name. So this screen edits what `can('branding')`
 * adds and points at Settings for the rest, rather than quietly holding two of
 * six and leaving an organizer hunting for the cover image.
 *
 * ## What is stored and what is shown are two different reads
 *
 * `GET /groups/:idOrSlug` renders `logoMediaId` and `websiteUrl` only while the
 * plan holds — the rendering decision ADR-090 §2 describes — but it sends an
 * **organizer** the stored columns whatever the plan says, and `upgrades`
 * beside them. That pair is what lets this screen show the logo somebody
 * uploaded *and* say it is not appearing, which is the difference between "your
 * plan changed" and "our software deleted your logo". Guessing from an absent
 * value would have said the second.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { GroupBrandingForm } from '@/components/groups/branding-forms';
import { gateGroup } from '@/components/groups/group-gate';
import { groupDetail } from '@/lib/server/groups';
import { groupGallery, toPhotoOptions } from '@/lib/server/media';

const EDIT = 'permission.group.edit';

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
  const gate = await gateGroup(groupId, EDIT);
  if (!gate.ok) return gate.page;

  const [t, detail, photos] = await Promise.all([
    getTranslations('groups.branding'),
    groupDetail(groupId),
    groupGallery(groupId),
  ]);

  const options = photos.ok ? toPhotoOptions(photos.data) : [];

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('logo')}>
        {detail.ok ? (
          <GroupBrandingForm
            groupId={groupId}
            csrfField={<CsrfField />}
            photos={options}
            branding={{
              logoMediaId: detail.data.logoMediaId,
              websiteUrl: detail.data.websiteUrl,
            }}
            brandingLive={detail.data.upgrades.branding}
          />
        ) : (
          <ReadNotice reason={detail.reason} />
        )}
      </Panel>

      <Panel title={t('cover')}>
        <p className="text-sm text-foreground-muted">{t('coverHint')}</p>
      </Panel>
    </>
  );
}
