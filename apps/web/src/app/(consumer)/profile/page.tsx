/**
 * `/profile` — the unified profile's own columns and its media library.
 *
 * `PROF-1`, feature map §2: display name, bio, photo/media library (N items,
 * reorderable), home location, language. The dating extension is `/profile/dating`
 * and the privacy block is `/profile/privacy`, because each is a different
 * shape of form against a different endpoint and one page of all three would be
 * a page nobody could find anything on.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button, cardVariants, cn, type MediaLibraryItem } from '@jeiger/ui';
import type { MediaView } from '@jeiger/contracts';

import { MediaLibrary } from '@/components/profile/media-library';
import { ProfileEditor } from '@/components/profile/profile-editor';
import { csrfToken } from '@/lib/server/csrf';
import { toResolvedImage } from '@/lib/server/media';
import { myProfile, profileMedia } from '@/lib/server/profile';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('profile');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function ProfilePage(): Promise<React.JSX.Element> {
  const [t, profile, csrf] = await Promise.all([
    getTranslations('profile'),
    myProfile(),
    csrfToken(),
  ]);

  // `proxy.ts` has already redirected a visitor with no session cookie. This is
  // the second check the app's own rule asks for, because a route table is a
  // routing decision rather than an authorisation one — and a cookie that has
  // expired since the proxy looked lands here.
  if (profile === null) {
    redirect(`/login?next=${encodeURIComponent('/profile')}`);
  }

  const media = await profileMedia(profile.userId);

  return (
    // TASK-117s PR-3: each section is a floating glass card; the fields inside
    // keep their solid surfaces.
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <nav aria-label={t('sectionsLabel')} className="flex flex-wrap gap-2">
          <Button asChild variant="secondary" size="sm">
            <Link href="/profile/dating">{t('nav.dating')}</Link>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <Link href="/profile/privacy">{t('nav.privacy')}</Link>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <Link href="/profile/preview">{t('nav.preview')}</Link>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <Link href="/games">{t('nav.games')}</Link>
          </Button>
        </nav>
      </div>

      <section
        aria-labelledby="basics-heading"
        className={cn(cardVariants({ variant: 'glass' }), 'flex flex-col gap-4 p-6')}
      >
        <h2 id="basics-heading" className="type-h3">
          {t('basicsHeading')}
        </h2>
        <ProfileEditor profile={profile} completion={profile.completion} csrf={csrf} />
      </section>

      <section
        aria-labelledby="media-heading"
        className={cn(cardVariants({ variant: 'glass' }), 'flex flex-col gap-4 p-6')}
      >
        <h2 id="media-heading" className="type-h3">
          {t('mediaHeading')}
        </h2>
        <MediaLibrary
          userId={profile.userId}
          items={media.map((item, index) => toLibraryItem(item, index, t('media.itemFallback')))}
          csrf={csrf}
        />
      </section>
    </div>
  );
}

/**
 * A gallery item as the grid renders it.
 *
 * The gallery answers whole `MediaView`s — variants and all — so `toResolvedImage`
 * builds the `src` and `srcset` with no second request. A `pending` item has no
 * approved variant yet and renders as a labelled placeholder, which is the
 * honest state rather than a broken image.
 */
function toLibraryItem(media: MediaView, position: number, fallback: string): MediaLibraryItem {
  const image = toResolvedImage(media);

  return {
    id: media.id,
    url: image?.url,
    ...(image === undefined
      ? {}
      : {
          width: image.width,
          height: image.height,
          srcSet: image.srcSet,
          // `MED-1`, P85a: covered in its owner's own library too. They know
          // what they uploaded; the screen they are sitting at may be shared.
          sensitive: image.sensitive,
          previewUrl: image.previewUrl,
        }),
    status:
      media.status === 'approved'
        ? 'approved'
        : media.status === 'rejected'
          ? 'rejected'
          : 'pending',
    /*
     * The caption if there is one, otherwise "photo N".
     *
     * Never the file name: it is chosen by the uploader, is often meaningless
     * (`IMG_4821.HEIC`) and can carry anything. The position is what makes the
     * reorder buttons distinguishable from each other, which is the job this
     * string actually has to do.
     */
    alt: media.caption ?? fallback.replace('{position}', String(position + 1)),
  };
}
