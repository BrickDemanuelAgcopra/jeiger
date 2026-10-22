/**
 * `/profile/preview` — "preview as others see it" (`PROF-4`, feature map §2).
 *
 * `GET /me/profile/preview` is answered by running the **public** path against
 * the owner's own id, so this is not a second rendering that could disagree
 * with the real one — it is the real one, with `viewerRelation` echoed back so
 * the page can label what it is showing.
 *
 * What is deliberately absent: any indication of what was *hidden*. A viewer
 * learns what they may see and never what they may not, because "this profile
 * has an ethnicity you cannot see" is itself a disclosure — and a preview that
 * showed the owner the gaps would be describing the public page inaccurately.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button, CompletionMeter } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { ProfileAiInsights, type InsightPhoto } from '@/components/profile/ai-insights';
import { csrfToken } from '@/lib/server/csrf';
import { toResolvedImage } from '@/lib/server/media';
import { preview, profileMedia } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('profile.preview');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function ProfilePreviewPage(): Promise<React.JSX.Element> {
  const [t, signedIn, view, csrf] = await Promise.all([
    getTranslations('profile.preview'),
    hasSessionCookie(),
    preview(),
    csrfToken(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/profile/preview')}`);
  }

  /*
   * A brand-new account has no `profiles` row — `ProfileService.preview` answers
   * 404 until the first write creates one, while `GET /me/profile` synthesises
   * the empty view. So "signed in but nothing to preview" is a real state and
   * not a session problem, and sending somebody to sign in for it would bounce
   * them straight back out again through the proxy.
   *
   * Recorded in PRD §12.
   */
  if (view === null) {
    return (
      <div className="flex max-w-2xl flex-col gap-4">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('nothingYet')}</p>
        <Button asChild variant="secondary" className="self-start">
          <Link href="/profile">{t('backToProfile')}</Link>
        </Button>
      </div>
    );
  }

  /*
   * The gallery, resolved here so the photo panel can put a thumbnail beside
   * each note. It is the owner's own, which is the same set the API showed the
   * model — a note about a photo this page could not name would be advice
   * nobody could act on.
   *
   * **Not covered, and that is deliberate** (`MED-1`, P85f). The owner's
   * library at `/profile` draws the Private Detector's cover, because it is a
   * grid somebody browses and may well be open on a shared screen. This is
   * not that: every thumbnail here exists to say *which* photograph a piece of
   * advice is about, the panel is opened by a button its owner presses about
   * their own pictures, and a covered one would turn "this one is too dark"
   * into advice about a grey square.
   */
  const photos: readonly InsightPhoto[] = (await profileMedia(view.userId)).flatMap((media) => {
    const image = toResolvedImage(media);
    if (image === undefined) return [];
    return image.srcSet === undefined
      ? [{ mediaId: media.id, url: image.url }]
      : [{ mediaId: media.id, url: image.url, srcSet: image.srcSet }];
  });

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/profile">{t('backToProfile')}</Link>
        </Button>
      </div>

      <p role="note" className={glassPanel('p-3 type-body-sm text-foreground-muted')}>
        {t('explain', { relation: t(`relations.${view.viewerRelation}`) })}
      </p>

      <section
        aria-labelledby="preview-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="preview-heading" className="type-h3">
          {view.displayName ?? t('noName')}
        </h2>

        {view.bio === null ? null : <p className="type-body-sm text-foreground">{view.bio}</p>}

        <CompletionMeter value={view.completionPct} label={t('completion')} />

        {view.badges.length === 0 ? null : (
          <ul aria-label={t('badges')} className="flex flex-wrap gap-2">
            {view.badges.map((badge) => (
              <li
                key={badge.badgeKey}
                className="rounded-full border border-border px-2 py-0.5 type-caption text-foreground-muted"
              >
                {/* The server's own label, not a key this app would have to translate. */}
                {badge.label}
              </li>
            ))}
          </ul>
        )}

        {view.stats.length === 0 ? null : (
          <dl className="flex flex-wrap gap-x-6 gap-y-1">
            {view.stats.map((stat) => (
              <div key={stat.key} className="flex gap-1.5">
                <dt className="type-caption text-foreground-subtle">{stat.key}</dt>
                <dd className="type-caption text-foreground">{stat.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {view.fields.length === 0 ? (
          <p className="type-body-sm text-foreground-muted">{t('noAnswers')}</p>
        ) : (
          <dl className="flex flex-col gap-1">
            {view.fields.map((field) => (
              <div key={field.fieldKey} className="flex gap-2">
                <dt className="type-caption text-foreground-subtle">{field.fieldKey}</dt>
                <dd className="type-caption text-foreground">{renderValue(field.value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {/*
        `PROF-4`'s guidance, photo feedback and Best Photo (P84c's routes,
        P84e's surface). Beside the preview because both answer "how does this
        look to somebody else?", which is what this page is for — and both are
        buttons rather than reads, because each asks a model and the photo one
        sends pixels.
      */}
      <ProfileAiInsights csrf={csrf} photos={photos} />
    </div>
  );
}

/**
 * An answer, as text.
 *
 * `value` is `unknown` on the wire because the nine field types are nine
 * shapes, and this renders the two that are legible without knowing which —
 * a scalar and a list of them. Anything else (a prompt answer, an artist list)
 * shows its count, which is honest and is not a guess at somebody's formatting.
 */
function renderValue(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    const scalars = value.filter((entry) => typeof entry === 'string' || typeof entry === 'number');
    return scalars.length === value.length ? scalars.join(', ') : String(value.length);
  }
  return '';
}
