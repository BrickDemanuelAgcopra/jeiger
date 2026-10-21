/**
 * One person, as every dating surface draws them (P72).
 *
 * Presentational and hook-free apart from translations, so the deck, Discover
 * and Liked You share it. The photo is a plain `<img>` for the reason the
 * business header gives: the media origin is deployment configuration, and the
 * CSP already admits it.
 */

import { useTranslations } from 'next-intl';

import { SensitivePhoto, type PhotoSafety } from '@/components/media/sensitive-photo';
import type { PersonCard } from '@/lib/dating-view';
import { glassPanel } from '@/lib/glass';

export function PersonCardView({
  person,
  headingLevel = 'h2',
  photoSafety,
  children,
}: {
  readonly person: PersonCard;
  readonly headingLevel?: 'h2' | 'h3';
  /**
   * What a viewer may do about a covered photograph (`MED-1`, P85a).
   *
   * This is the one surface in `apps/web` where **block** is a true control:
   * a candidate's photographs are `ownerType: 'profile'`, so the owner is an
   * account and there is somebody on the other end of it. Absent when the
   * photograph is not covered — the cover is what the controls belong to.
   */
  readonly photoSafety?: PhotoSafety | undefined;
  /** The actions under the card. */
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('dating.card');
  const Heading = headingLevel;
  const name = person.name ?? t('noName');

  return (
    <article
      className={glassPanel('flex flex-col gap-3 p-4')}
      aria-label={name}
      data-testid="person-card"
      data-user-id={person.userId}
    >
      {person.photo === null ? (
        <div className="flex aspect-[4/5] items-center justify-center rounded-xl bg-surface-muted text-sm text-foreground-subtle">
          {t('noPhoto')}
        </div>
      ) : (
        <SensitivePhoto
          sensitive={person.photo.sensitive}
          previewUrl={person.photo.previewUrl}
          safety={photoSafety}
          className="aspect-[4/5] w-full rounded-xl"
        >
          <img
            src={person.photo.url}
            srcSet={person.photo.srcSet}
            sizes="(min-width: 640px) 28rem, 100vw"
            alt={t('photoOf', { name })}
            className="aspect-[4/5] w-full rounded-xl object-cover"
          />
        </SensitivePhoto>
      )}

      <div className="flex flex-wrap items-baseline gap-2">
        <Heading className="type-h2">{name}</Heading>
        {person.verified ? (
          <span className="rounded-full border border-border px-2 py-0.5 type-caption">
            {t('verified')}
          </span>
        ) : null}
        {person.distanceKm === null ? null : (
          <span className="type-caption text-foreground-muted">
            {t('distance', { km: Math.max(1, Math.round(person.distanceKm)) })}
          </span>
        )}
      </div>

      {person.relaxed ? (
        <p className="type-caption text-foreground-subtle">{t('relaxed')}</p>
      ) : null}

      {person.bio === null ? null : <p className="type-body-sm">{person.bio}</p>}

      {person.badges.length === 0 ? null : (
        <ul aria-label={t('badges')} className="flex flex-wrap gap-2">
          {person.badges.map((badge) => (
            <li
              key={badge}
              className="rounded-full border border-border px-2 py-0.5 type-caption text-foreground-muted"
            >
              {badge}
            </li>
          ))}
        </ul>
      )}

      {children}
    </article>
  );
}
