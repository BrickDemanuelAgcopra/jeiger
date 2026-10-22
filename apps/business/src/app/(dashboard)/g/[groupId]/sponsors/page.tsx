/**
 * A group's Sponsors screen (P82b · `PAGE-1`; feature map §25 row 5).
 *
 * ## The one thing on this console a second reader decides
 *
 * A sponsor is a logo and a link on a page **other people's members** read, so
 * it ships `pending` and shows nobody until an administrator approves it —
 * and editing the name, the logo or the link puts an approved row back in the
 * queue, because otherwise anybody running a group could swap an approved logo
 * for an unapproved one. Both facts are said on the screen before the save
 * rather than explained after it.
 *
 * `decisionNote` is rendered beside a rejected row for the same reason: it is
 * why a logo is not appearing, and an organizer who cannot read it has no way
 * to fix it. A visitor sees neither the status nor the note — the group's
 * public read carries `PublicSponsorResponse`, which has neither field.
 *
 * ## `?sponsor=<id>` edits, and an unknown id edits nothing
 *
 * The same arrangement as Posts and Portfolio: a query parameter fills the
 * editor, checked against the sponsors this group actually has rather than
 * echoed back.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { glassFrames } from '@jeiger/ui';

import { glassAs } from '@/components/glass';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import {
  SponsorEditor,
  SponsorRowActions,
  SponsorStatusBadge,
} from '@/components/groups/branding-forms';
import { gateGroup } from '@/components/groups/group-gate';
import { groupConsolePath } from '@/lib/group-nav';
import { groupDetail, sponsorsOf } from '@/lib/server/groups';
import { groupGallery, toPhotoOptions } from '@/lib/server/media';

const EDIT = 'permission.group.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.sponsors');
  return { title: t('title') };
}

export default async function GroupSponsorsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ groupId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const gate = await gateGroup(groupId, EDIT);
  if (!gate.ok) return gate.page;

  const [query, t, sponsors, detail, photos] = await Promise.all([
    searchParams,
    getTranslations('groups.sponsors'),
    sponsorsOf(groupId),
    groupDetail(groupId),
    groupGallery(groupId),
  ]);

  const options = photos.ok ? toPhotoOptions(photos.data) : [];
  const wanted = typeof query['sponsor'] === 'string' ? query['sponsor'] : undefined;
  const editing = sponsors.ok ? sponsors.data.find((sponsor) => sponsor.id === wanted) : undefined;
  const ids = sponsors.ok ? sponsors.data.map((sponsor) => sponsor.id) : [];
  const path = groupConsolePath(groupId, 'sponsors');
  const owner = { type: 'group', id: groupId } as const;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      {detail.ok && !detail.data.upgrades.sponsors ? (
        <p className={glassAs(glassFrames.strip, 'block px-3 py-2 text-sm text-foreground-muted')}>
          {/* The same shape of sentence Branding uses, and for the same reason:
              the rows are kept and simply not rendered, so nothing is lost. */}
          {t('notIncluded')}
        </p>
      ) : null}

      <Panel title={editing === undefined ? t('new') : t('editing')}>
        <SponsorEditor
          owner={owner}
          csrfField={<CsrfField />}
          photos={options}
          {...(editing === undefined ? {} : { sponsor: editing })}
        />
        {editing === undefined ? null : (
          <p className="mt-3 text-sm">
            <Link href={path} className="underline underline-offset-4">
              {t('cancel')}
            </Link>
          </p>
        )}
      </Panel>

      <Panel title={t('list')}>
        {!sponsors.ok ? (
          <ReadNotice reason={sponsors.reason} />
        ) : sponsors.data.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <ul className="space-y-4">
            {sponsors.data.map((sponsor) => (
              <li key={sponsor.id} className="space-y-2 rounded-md border border-border p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="type-title-sm flex-1">{sponsor.name}</h3>
                  <SponsorStatusBadge ownerType="group" status={sponsor.status} />
                </div>

                {sponsor.url === null ? null : (
                  <p className="text-sm break-all text-foreground-muted">{sponsor.url}</p>
                )}

                {sponsor.decisionNote === null ? null : (
                  <p className="text-sm">
                    <span className="text-foreground-muted">{t('decisionNote')}: </span>
                    {sponsor.decisionNote}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <Link
                    href={`${path}?sponsor=${encodeURIComponent(sponsor.id)}`}
                    className="text-sm underline underline-offset-4"
                  >
                    {t('edit')}
                  </Link>
                  <SponsorRowActions
                    owner={owner}
                    csrfField={<CsrfField />}
                    sponsorId={sponsor.id}
                    sponsorIds={ids}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
