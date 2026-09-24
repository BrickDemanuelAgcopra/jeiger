/**
 * `/events/:eventId/boost` — the organizer's Event Boost (`EVT-10`, feature map
 * §11 row 12 and §39; P87e, over P87a's API; ADR-106).
 *
 * ## Here rather than in `apps/business`
 *
 * The buyer is a **person** and the route is `/me/ads/promotions`: an organizer
 * boosting their own event has no `advertisers` row, no billing member and no
 * business at all. `apps/business` is scoped to `/b/:businessId` and
 * `/g/:groupId`, and most events have neither — every Date Event, every
 * standalone Meetup, every `standard` event (PRD §12 q657, which put the queue,
 * the door and the ticket catalogue here for the same reason). A *business*
 * boosting an event at its venue is P79's separate purchase and belongs in the
 * advertiser console, which is TASK-093's.
 *
 * ## Only the organizer, and the page says so rather than 403-ing
 *
 * `EventAccess.canEdit` is the organizer **or** `permission.event.edit` at the
 * event's group, and `isOrganizerEvent` answers that wider question — but
 * `PromotionService.purchaseAsOrganizer` admits the organizer alone
 * (`subject_not_owned`, PRD §12 q660: spending somebody's money is not the same
 * permission as editing their event). So a group editor who may edit this event
 * is drawn a sentence naming why, not a form that would be refused (the P54
 * rule, and P82a's "a control that offers nothing must say why").
 *
 * ## The catalogue is not gated, so the page asks the flags itself
 *
 * `GET /ads/packages` is `@Public()` and answers the same catalogue whatever
 * the switches say — the `event_boost` and `ads` flags are asked **in the
 * service, at the buy** (the P82b arrangement, because a route carrying no
 * `@Requires()` is a route the guard never runs). So a screen that only read
 * the catalogue would draw a whole purchase form and refuse it on submit. It
 * asks `GET /flags/evaluate` for itself instead — `myFlagsOf`, which carries
 * the session and the edge headers, because a country-targeted flag resolves
 * off for a caller whose country the request does not carry.
 *
 * That answer and the guard's can disagree for the length of the flags cache,
 * so this decides what to *draw* and the purchase decides what happens; the
 * panel words `boost_unavailable` for the window where they differ.
 *
 * The boost list is never gated either way, so a boost bought before the switch
 * was turned off is still listed and still cancellable.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import {
  IdSchema,
  boostsForEvent,
  isOrganizerEvent,
  isPersonalPromotionKind,
} from '@jeiger/contracts';

import { BoostPanel, type BoostInterest } from '@/components/events/boost-panel';
import { isRefused, myBoosts, promotionPackages } from '@/lib/server/ads';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { eventView } from '@/lib/server/events';
import { myFlagsOf } from '@/lib/server/flags';
import { myProfile } from '@/lib/server/profile';
import { topics } from '@/lib/server/taxonomy';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.boost');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function BoostPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, query, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations('events.boost'),
    getLocale(),
  ]);
  if (!IdSchema.safeParse(eventId).success) notFound();

  const [event, me, packages, boosts, csrf, allTopics, flags] = await Promise.all([
    eventView(eventId),
    myProfile(),
    promotionPackages(),
    myBoosts(),
    csrfToken(),
    topics(),
    myFlagsOf(['ads', 'event_boost']),
  ]);

  // Anybody who may not edit this event has no business on this screen, and
  // the API would answer the same 404 for every read it makes.
  if (event === null || !isOrganizerEvent(event)) notFound();

  const mine = me !== null && event.organizerUserId === me.userId;
  const labels = new Map(allTopics.map((topic) => [topic.id, topic.name]));
  const interests: readonly BoostInterest[] = event.topicIds.flatMap((id) => {
    const label = labels.get(id);
    return label === undefined ? [] : [{ id, label }];
  });

  const catalogue = isRefused(packages) || packages === null ? [] : packages;
  const mineOnly = isRefused(boosts) || boosts === null ? [] : boostsForEvent(boosts, eventId);
  // Both, because either one off is the whole feature off — the service asks
  // for `ads && event_boost` and it would be dishonest for one half to keep
  // selling.
  const boostable = flags.ads && flags.event_boost;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="type-body-sm text-foreground-muted">
          {t('subtitle', { event: event.title ?? t('untitled') })}
        </p>
      </header>

      {query['bought'] === '1' ? (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="boost-bought"
        >
          {t('bought')}
        </output>
      ) : null}
      {query['cancelled'] === '1' ? (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="boost-cancelled"
        >
          {t('cancelled')}
        </output>
      ) : null}

      {mine ? (
        <>
          {boostable ? null : (
            <output
              className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
              data-testid="boost-unavailable"
            >
              {t('unavailable')}
            </output>
          )}
          <BoostPanel
            csrf={csrf}
            eventId={eventId}
            eventTitle={event.title ?? ''}
            packages={catalogue.filter((item) => isPersonalPromotionKind(item.kind))}
            sellable={boostable}
            boosts={mineOnly}
            interests={interests}
            locationId={event.locationId}
            publishableKey={stripePublishableKey()}
            locale={locale}
          />
        </>
      ) : (
        <p className="type-body-sm text-foreground-muted" data-testid="boost-not-organizer">
          {t('organizerOnly')}
        </p>
      )}
    </div>
  );
}
