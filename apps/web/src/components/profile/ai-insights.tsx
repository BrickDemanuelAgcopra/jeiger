'use client';

/**
 * `PROF-4` · feature map §33 — profile guidance, photo feedback and Best Photo
 * (P84c's routes, drawn here by P84e).
 *
 * Beside the preview, because the question both answer is "how does this look
 * to somebody else?" — which is what the preview page is for.
 *
 * ## Asked for, never read on load
 *
 * Both routes call a model synchronously and the photo one sends **pixels**,
 * billed per image. A read while rendering this page would bill a vendor for
 * every visit somebody paid to their own profile, which is a cost nobody
 * decided (P83b's rule). Two buttons, two decisions.
 *
 * ## Best Photo highlights and never reorders
 *
 * There is no primary-photo column and no apply route (PRD §12 q594): "Best
 * Photo" is advice, and the owner reorders their own gallery in the media
 * library if they agree. A button here that reordered would make a machine's
 * opinion part of the profile's state, and would then need a second decision
 * about what happens when the model changes its mind.
 *
 * ## One empty answer for every way the model can fail — and not for a refusal
 *
 * `photo.insights` is a **boolean** capability, so nothing is spent and every
 * way the model can fail to help — switched off, no prompt, no photos, too
 * slow, an unusable completion — renders the same sentence.
 *
 * `can()` saying no is worded by its **step** instead (P72). On a fresh
 * deployment `ai_photo_feedback` ships off, so the step is `flag` and the
 * answer is "not available here"; once an operator turns it on it becomes
 * `plan`, because no plan grants the key (PRD §12 q33) — and *that* is
 * something the reader can act on.
 *
 * Which steps get a sentence, and whether an answer is worth drawing, are
 * `@jeiger/contracts`' `aiDenialStep`, `hasProfileGuidance` and
 * `hasPhotoInsights` since P84f: `apps/mobile` draws the same two panels, and
 * `best` and `notes` failing independently is exactly the kind of rule a
 * second copy gets subtly wrong.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import { aiDenialStep, hasPhotoInsights, hasProfileGuidance } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { profileGuidance, profilePhotoInsights } from '@/actions/profile.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

/** One profile photo, already resolved to a URL by the server. */
export interface InsightPhoto {
  readonly mediaId: string;
  readonly url: string;
  readonly srcSet?: string;
}

export function ProfileAiInsights({
  csrf,
  photos,
}: {
  readonly csrf: string;
  readonly photos: readonly InsightPhoto[];
}): React.JSX.Element {
  const t = useTranslations('profile.insights');

  return (
    <section
      aria-labelledby="ai-insights-heading"
      className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
    >
      <h2 id="ai-insights-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="type-caption text-foreground-subtle">{t('advisory')}</p>

      <GuidancePanel csrf={csrf} />
      <PhotoPanel csrf={csrf} photos={photos} />
    </section>
  );
}

function GuidancePanel({ csrf }: { readonly csrf: string }): React.JSX.Element {
  const t = useTranslations('profile.insights');
  const [result, formAction, pending] = useActionState(profileGuidance, undefined);
  const answer = result?.ok === true ? result.data : undefined;
  const denied = result?.ok === false ? aiDenialStep(result.code) : undefined;

  return (
    <div className="flex flex-col gap-2">
      <form action={formAction} className="flex flex-col gap-2">
        <CsrfField token={csrf} />
        {denied === undefined ? <FormError result={result} /> : null}
        <Button type="submit" variant="secondary" loading={pending} className="self-start">
          {t('guidanceButton')}
        </Button>
      </form>

      {denied === undefined ? null : (
        <output
          data-testid="profile-ai-denied"
          className="block type-body-sm text-foreground-muted"
        >
          {t(`denied.${denied}`)}
        </output>
      )}

      {answer === undefined ? null : hasProfileGuidance(answer) ? (
        <ul data-testid="profile-guidance" className="flex flex-col gap-2">
          {answer.tips.map((tip) => (
            <li key={tip.area} className="flex flex-col gap-0.5">
              {/* `label` is the **platform's** name for the area, never the
                  model's wording of it, so a tip and the editor agree about
                  what it is called. */}
              <span className="type-label text-foreground-subtle">{tip.label}</span>
              <span className="text-sm">{tip.text}</span>
            </li>
          ))}
        </ul>
      ) : (
        <output
          data-testid="profile-guidance-unavailable"
          className="block type-body-sm text-foreground-muted"
        >
          {t('unavailable')}
        </output>
      )}
    </div>
  );
}

function PhotoPanel({
  csrf,
  photos,
}: {
  readonly csrf: string;
  readonly photos: readonly InsightPhoto[];
}): React.JSX.Element {
  const t = useTranslations('profile.insights');
  const [result, formAction, pending] = useActionState(profilePhotoInsights, undefined);
  const answer = result?.ok === true ? result.data : undefined;
  const denied = result?.ok === false ? aiDenialStep(result.code) : undefined;
  const byId = new Map(photos.map((photo) => [photo.mediaId, photo]));

  return (
    <div className="flex flex-col gap-2">
      <form action={formAction} className="flex flex-col gap-2">
        <CsrfField token={csrf} />
        {denied === undefined ? <FormError result={result} /> : null}
        <Button
          type="submit"
          variant="secondary"
          loading={pending}
          disabled={photos.length === 0}
          className="self-start"
        >
          {t('photosButton')}
        </Button>
        {photos.length === 0 ? (
          <span className="type-caption text-foreground-subtle">{t('noPhotos')}</span>
        ) : null}
      </form>

      {denied === undefined ? null : (
        <output
          data-testid="photo-insights-denied"
          className="block type-body-sm text-foreground-muted"
        >
          {t(`denied.${denied}`)}
        </output>
      )}

      {answer === undefined ? null : hasPhotoInsights(answer) ? (
        <div data-testid="photo-insights" className="flex flex-col gap-3">
          {answer.best === null ? null : (
            <div className="flex items-start gap-3">
              <Thumbnail photo={byId.get(answer.best.mediaId)} />
              <p className="text-sm">
                <span className="type-label text-foreground-subtle">{t('bestPhoto')} </span>
                <span className="text-foreground-muted">{answer.best.why}</span>
              </p>
            </div>
          )}

          {answer.notes.length === 0 ? null : (
            <ul className="flex flex-col gap-2">
              {answer.notes.map((note) => (
                <li key={note.mediaId} className="flex items-start gap-3">
                  <Thumbnail photo={byId.get(note.mediaId)} />
                  <span className="text-sm text-foreground-muted">{note.text}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <output
          data-testid="photo-insights-unavailable"
          className="block type-body-sm text-foreground-muted"
        >
          {t('unavailable')}
        </output>
      )}
    </div>
  );
}

/**
 * The photo a note is about.
 *
 * A placeholder rather than nothing when the id does not resolve: the answer
 * was computed from the gallery as it was a moment ago, and a photo deleted
 * since would otherwise leave a sentence about no particular picture.
 */
function Thumbnail({ photo }: { readonly photo: InsightPhoto | undefined }): React.JSX.Element {
  if (photo === undefined) {
    return <span aria-hidden="true" className="jg-placeholder size-14 shrink-0 rounded-sm" />;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- the media CDN origin
    // is an operator's `remotePatterns` decision; a photo on a host nobody
    // allow-listed should not show rather than fail the render.
    <img
      src={photo.url}
      {...(photo.srcSet === undefined ? {} : { srcSet: photo.srcSet, sizes: '56px' })}
      alt=""
      className="size-14 shrink-0 rounded-sm object-cover"
      loading="lazy"
    />
  );
}
