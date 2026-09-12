/**
 * Content ▸ Photos/Videos (`MED-1`, feature map §17, §40).
 *
 * The moderation queue every uploaded image and video passes through before it
 * is visible anywhere. The same queue as *Profiles ▸ Media*, deliberately — a
 * profile-only copy would let one starve while somebody worked the other, and
 * one pipeline fills both.
 *
 * The `media.*` settings that bound uploads live on the Profiles screen rather
 * than being duplicated here; this one is the work.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { MediaQueue } from '@/components/content/media-queue';
import { PageHeader, Panel } from '@/components/panel';
import { isMediaStatus } from '@/lib/media-status';

export const metadata: Metadata = { title: 'Photos/Videos' };

export default async function PhotosVideosPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const asked = one(params['status']);

  return (
    <>
      <PageHeader
        title="Photos/Videos"
        description="Everything uploaded anywhere on the platform, waiting on a human. The automated pipeline has already refused what it can — magic-byte checks, image bombs, the Private Detector — so what reaches here is what a machine would not decide alone."
      />

      <MediaQueue
        status={asked !== undefined && isMediaStatus(asked) ? asked : 'pending'}
        from="/content/photos-videos"
      />

      <Panel title="The limits that bound all of this">
        <p className="text-sm text-foreground-muted">
          Sizes, dimensions, the variant ladder, the signed-URL TTL and the video bounds are the{' '}
          <span className="font-mono">media.*</span> family in the configuration catalogue, edited
          on{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/profiles/media' as Route}
          >
            Profiles ▸ Media
          </Link>
          . They are there rather than here because they are one family of rows and two editors for
          one family is how the two stop agreeing.
        </p>
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
