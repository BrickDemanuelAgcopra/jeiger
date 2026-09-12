/**
 * Profiles ▸ Media (`MED-1`, `PROF-1`, feature map §2, §17, §40).
 *
 * Two things an operator needs about profile photographs, on one screen: the
 * rules that bound them, and the queue of the ones waiting on a human.
 *
 * ## The limits are config rows, not code
 *
 * `media.max_images_per_entity`, `media.max_video_duration_seconds`,
 * `media.image_variants`, `media.max_image_dimension` and the rest are the
 * `media.*` family in the catalogue, and `profile.*` carries the name and bio
 * lengths beside them. `SettingsScreen` is the console for that family and this
 * is it pointed at two prefixes — a screen that restated the keys would be a
 * second place for one to go missing.
 *
 * ## The queue is the same queue Content ▸ Photos/Videos shows
 *
 * Not a profile-only copy. A second queue would let one starve while somebody
 * worked the other, and the pipeline that fills both is one pipeline.
 */

import type { Metadata } from 'next';
import { isMediaStatus } from '@/lib/media-status';

import { SettingsScreen } from '@/components/config/settings-screen';
import { MediaQueue } from '@/components/content/media-queue';
import { PageHeader } from '@/components/panel';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Media' };

export default async function ProfilesMediaPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const asked = one(params['status']);

  const [session, settings] = await Promise.all([currentSession(), listConfig()]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Media"
        description="What a profile may carry and how it is processed — the upload limits, the variant ladder and the moderation queue every image passes through before it is visible."
      />

      <MediaQueue
        status={asked !== undefined && isMediaStatus(asked) ? asked : 'pending'}
        from="/profiles/media"
      />

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        prefixes={['media.', 'profile.']}
        emptyMessage="No media or profile settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
