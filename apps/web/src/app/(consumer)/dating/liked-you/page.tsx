/**
 * `/dating/liked-you` — who liked you (P72 · `DATE-5`; `LIKED_YOU_DEEP_LINK`).
 *
 * ## Two shapes, and the page never un-blurs one
 *
 * `can('dating.liked_you.full')` picks the answer on the server: the full page
 * (people, Notes, a cursor) or the blurred one — a count and each like's signal
 * and instant, **no identifying fact at all** (PRD §12 q394). The blur is the
 * absence of data, so this page draws placeholder tiles and the upgrade prompt
 * the blurred page's `reason` names; there is nothing to reveal client-side.
 *
 * A like back from the full grid is an ordinary like on a person who already
 * likes you, which the API turns into a match ("instant match").
 *
 * ## Grid or list — the `liked_you_layout` experiment
 *
 * TASK-105c (q1076): this person's arm lays both shapes out as today's grid
 * (the control) or one person per row (`list`); the people, Notes, filters and
 * actions are the same in both. A person in an arm has it shown here once
 * somebody is drawn, so the page posts the exposure then; an empty, refused or
 * unavailable page draws neither layout and posts nothing.
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import { DatingLikedYouQuerySchema } from '@jeiger/contracts';

import { DatingHeader, RefusedSection } from '@/components/dating/dating-header';
import { ExposureBeacon } from '@/components/experiments/exposure-beacon';
import { PersonActions } from '@/components/dating/person-actions';
import { PersonCardView } from '@/components/dating/person-card-view';
import { UpgradeNotice } from '@/components/dating/upgrade-notice';
import { likedYouLayoutOf } from '@/lib/experiment-arms';
import { csrfToken } from '@/lib/server/csrf';
import { photoSafetyByKey } from '@/lib/server/photo-safety';
import { isRefused, likedYou, personCards } from '@/lib/server/dating';
import { myArmOf } from '@/lib/server/experiments';
import { hasSessionCookie } from '@/lib/server/session';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dating.likedYou');
  return { title: t('title'), robots: { index: false, follow: false } };
}

const FILTER_KEYS = ['minAge', 'maxAge', 'maxDistanceKm', 'verifiedOnly', 'signal'] as const;

export default async function LikedYouPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, signedIn, csrf, query] = await Promise.all([
    getTranslations('dating.likedYou'),
    hasSessionCookie(),
    csrfToken(),
    searchParams,
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/dating/liked-you')}`);

  // Only what the contracts schema accepts is forwarded; anything else is dropped.
  const raw: Record<string, string> = {};
  for (const key of FILTER_KEYS) {
    const value = query[key];
    if (typeof value === 'string' && value.length > 0) raw[key] = value;
  }
  const parsed = DatingLikedYouQuerySchema.safeParse(raw);
  const forwarded = new URLSearchParams(parsed.success ? raw : {});

  const [page, layoutArm] = await Promise.all([likedYou(forwarded), myArmOf('liked_you_layout')]);
  const layout = likedYouLayoutOf(layoutArm);
  // The layout is only seen where there is somebody to lay out.
  const beaconFor = (shown: number): React.ReactNode =>
    layoutArm === null || shown === 0 ? null : <ExposureBeacon surface="liked_you_layout" />;
  const header = <DatingHeader title={t('title')} intro={t('intro')} current="/dating/liked-you" />;

  if (page === null || isRefused(page)) {
    return (
      <>
        {header}
        {page === null ? (
          <p className="text-sm">{t('unavailable')}</p>
        ) : (
          <RefusedSection refused={page} feature={t('title')} />
        )}
      </>
    );
  }

  if (page.mode === 'blurred') {
    return (
      <>
        {header}
        {beaconFor(page.items.length)}
        <p className="type-body-sm" data-testid="liked-you-count">
          {t('count', { count: page.total })}
        </p>
        <ul
          className={layout === 'list' ? 'flex flex-col gap-2' : 'grid grid-cols-3 gap-2'}
          aria-label={t('blurredLabel')}
          data-testid="liked-you-list"
          data-layout={layout}
        >
          {page.items.map((item, index) => (
            <li
              // A blurred item has no id by design; its position is all it is.
              key={`${item.likedAt}-${String(index)}`}
              className={
                layout === 'list'
                  ? 'flex h-14 items-center rounded-xl bg-surface-muted px-3 type-caption text-foreground-subtle'
                  : 'flex aspect-[4/5] items-end rounded-xl bg-surface-muted p-2 type-caption text-foreground-subtle'
              }
            >
              {item.signal === null ? t('like') : t(`signal.${item.signal}`)}
            </li>
          ))}
        </ul>
        <UpgradeNotice feature={t('title')} reason={page.reason} />
      </>
    );
  }

  const cards = await personCards(
    page.items.map((item) => ({ userId: item.userId, distanceKm: item.distanceKm })),
  );
  const byId = new Map(page.items.map((item) => [item.userId, item]));
  const photoSafety = await photoSafetyByKey(
    cards.flatMap((entry) =>
      entry.photo === null
        ? []
        : [
            {
              key: entry.userId,
              mediaId: entry.photo.mediaId,
              sensitive: entry.photo.sensitive,
              ownerUserId: entry.userId,
            },
          ],
    ),
  );

  return (
    <>
      {header}
      {beaconFor(cards.length)}
      <form method="get" className="flex flex-wrap items-end gap-3" aria-label={t('filters')}>
        <label className="flex flex-col text-sm">
          {t('minAge')}
          <input
            name="minAge"
            type="number"
            min={18}
            max={120}
            defaultValue={raw['minAge']}
            className="w-20 rounded-input border border-border bg-surface-sunken px-2 py-1"
          />
        </label>
        <label className="flex flex-col text-sm">
          {t('maxAge')}
          <input
            name="maxAge"
            type="number"
            min={18}
            max={120}
            defaultValue={raw['maxAge']}
            className="w-20 rounded-input border border-border bg-surface-sunken px-2 py-1"
          />
        </label>
        <label className="flex flex-col text-sm">
          {t('maxDistance')}
          <input
            name="maxDistanceKm"
            type="number"
            min={1}
            defaultValue={raw['maxDistanceKm']}
            className="w-24 rounded-input border border-border bg-surface-sunken px-2 py-1"
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            name="verifiedOnly"
            type="checkbox"
            value="true"
            defaultChecked={raw['verifiedOnly'] === 'true'}
          />
          {t('verifiedOnly')}
        </label>
        <Button type="submit" variant="secondary" size="sm">
          {t('apply')}
        </Button>
      </form>

      <p className="type-body-sm">{t('count', { count: page.total })}</p>

      {cards.length === 0 ? (
        <p className={glassPanel('p-4 text-sm')}>{t('empty')}</p>
      ) : (
        <ul
          className={layout === 'list' ? 'flex flex-col gap-4' : 'grid gap-4 sm:grid-cols-2'}
          aria-label={t('listLabel')}
          data-testid="liked-you-list"
          data-layout={layout}
        >
          {cards.map((card) => {
            const item = byId.get(card.userId);
            return (
              <li key={card.userId}>
                <PersonCardView person={card} photoSafety={photoSafety.get(card.userId)}>
                  {item?.signal === undefined || item.signal === null ? null : (
                    <p className="type-caption font-semibold">{t(`signal.${item.signal}`)}</p>
                  )}
                  {item?.note == null ? null : (
                    <blockquote className="border-l-2 border-border pl-3 text-sm">
                      {item.note.text}
                    </blockquote>
                  )}
                  <PersonActions
                    userId={card.userId}
                    name={card.name ?? t('someone')}
                    csrf={csrf}
                    credits={{ superswipe: null, note: null }}
                    likeLabel="likeBack"
                    signals={false}
                  />
                </PersonCardView>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
