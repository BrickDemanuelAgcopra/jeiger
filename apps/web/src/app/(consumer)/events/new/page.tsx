/**
 * `/events/new` — where `HOME-4`'s card menu and `BIZ-5`'s "Create Event here"
 * land, and the first step of the event form (P52 · `EVT-1`, `EVT-3`).
 *
 * ## Two ways in, and they carry different parameters
 *
 * | Parameter | Set by | Means |
 * | --- | --- | --- |
 * | `draft` | a masonry card | the id `POST /events/drafts` returned: kind, Theme, venue, currency |
 * | `venue` | a listing's Create Event here | the business to preselect |
 * | `type` | either, or a link | any kind in `EVENT_TYPES`, when there is no draft to say |
 *
 * ## Why the form is two steps
 *
 * The cost-share selector must render "the schemes allowed for the type via
 * `can()`", and that list is per event (`GET /events/:id/cost-share/schemes`);
 * participants are rows under an event, and the apportionment table is a
 * reading of them. So this step creates the draft event — converting the card's
 * draft, which is what makes the product its Theme — and the rest of the form
 * opens on `/events/:id/edit`, saving as it goes (feature map §11 "draft").
 *
 * ## Gating, and the kinds that had no way in at all
 *
 * `gateAll` over **every** kind's creation key — the decision `@Requires`
 * makes on `POST /events` — so an allowed kind is a choice, a kind the viewer
 * could upgrade into is a note, and anything else is not mentioned.
 *
 * Until P86c this page offered **`meetup` and `date` only**, because it was
 * built from `EVENT_DRAFT_FEATURE_KEYS` — which is the right list for a draft
 * made from a product card (a Theme belongs to a cost-share kind) and the
 * wrong one for creating an event. The consequence was that no surface could
 * create a `standard`, `community`, `network`, `fundraising` or `elite_only`
 * event, and `eventTypeTakesRsvps` excludes exactly the two that *were*
 * offered — so every one of `RSVP-1`..`RSVP-4` was on a kind no browser could
 * produce. The list now comes from `EVENT_TYPE_RULES`, which is the catalogue
 * the API gates on, so the two can no longer disagree.
 *
 * A **draft** still narrows to its own kind, which is what carrying a Theme
 * means.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTimeZone, getTranslations } from 'next-intl/server';
import { Button, formatMoney } from '@jeiger/ui';
import {
  CONSUMER_CREATABLE_EVENT_TYPES,
  EventOccasionSchema,
  currencyDigits,
  featureKeyForEventType,
  productCategoryTree,
  sportHintOf,
  type EventType,
} from '@jeiger/contracts';

import { DateCreateForm } from '@/components/events/date-create-form';
import { MeetupCreateForm } from '@/components/events/meetup-create-form';
import { NewEventForm } from '@/components/events/new-event-form';
import { OccasionForm } from '@/components/events/occasion-form';
import { glassPanel } from '@/components/events/panels';
import { business } from '@/lib/server/business';
import { gateAll } from '@/lib/server/can';
import { csrfToken } from '@/lib/server/csrf';
import { eventDraft, eventFormRules, themeProducts } from '@/lib/server/events';
import { myFlagsOf } from '@/lib/server/flags';
import { hasSessionCookie } from '@/lib/server/session';
import { categories, topics } from '@/lib/server/taxonomy';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.new');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

/**
 * Every kind the API will create for a consumer, in the document's own order.
 *
 * `can()` filters it per viewer, so a deployment that grants nothing shows
 * nothing and a plan that grants one shows one — the page states no policy of
 * its own about which kinds exist. P88f narrowed it from `EVENT_TYPES` to
 * `CONSUMER_CREATABLE_EVENT_TYPES`: `template` is a capability name no event
 * row may hold (P87b), and `community` is the official kind the API creates
 * only through the staff console (P88c) — a plan granting either key offered a
 * choice whose every submit was refused.
 */
const KINDS: readonly EventType[] = CONSUMER_CREATABLE_EVENT_TYPES;

export default async function NewEventPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, signedIn, locale] = await Promise.all([
    searchParams,
    getTranslations('events.new'),
    hasSessionCookie(),
    getLocale(),
  ]);

  const draftId = first(query['draft']);
  // TASK-251: Host a Party / Get a Friendly Game Going open their own form.
  const occasionParam = EventOccasionSchema.safeParse(first(query['occasion']));
  const occasion = occasionParam.success ? occasionParam.data : undefined;
  const venueId = first(query['venue']);
  const requestedType = first(query['type']);

  if (!signedIn) {
    // TASK-170 · `EVT-11`: every way in comes back as it came — the card's
    // draft, the listing's venue and a link's kind (`?type=meetup`).
    const back = new URLSearchParams();
    if (draftId !== undefined) back.set('draft', draftId);
    if (occasion !== undefined) back.set('occasion', occasion);
    if (venueId !== undefined) back.set('venue', venueId);
    const kind = KINDS.find((candidate) => candidate === requestedType);
    if (kind !== undefined) back.set('type', kind);
    const next = `/events/new${back.size === 0 ? '' : `?${back.toString()}`}`;
    redirect(`/login?next=${encodeURIComponent(next)}`);
  }

  const [draft, venue, gates, csrf] = await Promise.all([
    draftId === undefined ? null : eventDraft(draftId),
    venueId === undefined ? null : business(venueId),
    gateAll(KINDS.map((kind) => featureKeyForEventType(kind))),
    csrfToken(),
  ]);
  const theme = draft === null ? [] : await themeProducts(draft.themeProductIds);
  const draftVenue = draft?.venueBusinessId == null ? null : await business(draft.venueBusinessId);

  const allowed = KINDS.filter((kind) => gates[featureKeyForEventType(kind)] === 'allow');
  const upgradable = KINDS.filter((kind) => gates[featureKeyForEventType(kind)] === 'upgrade');
  const kinds = draft === null ? allowed : allowed.filter((kind) => kind === draft.type);
  const asked = KINDS.find((kind) => kind === requestedType);
  const initialKind: EventType =
    draft?.type ?? (asked !== undefined && kinds.includes(asked) ? asked : (kinds[0] ?? 'meetup'));
  const bookableVenue = venue !== null && venue.venueBookable ? venue : null;

  if (
    draft !== null &&
    draft.type === 'meetup' &&
    occasion !== undefined &&
    kinds.includes('meetup')
  ) {
    const [tOccasion, tree, timezone] = await Promise.all([
      getTranslations('events.occasion'),
      // The whole tree (TASK-273): the visitor-facing one leaves out empty kinds.
      categories('product').then(productCategoryTree),
      getTimeZone(),
    ]);
    // The sport the venue's category suggests, so the game form opens on it.
    const slugs = tree.flatMap((root) =>
      [root, ...root.children].filter((row) => row.id === draft.categoryId).map((row) => row.slug),
    );
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h1 className="type-h1 text-pretty">{tOccasion(`${occasion}.heading`)}</h1>
          <p className="text-foreground-muted">{tOccasion(`${occasion}.intro`)}</p>
        </div>
        <OccasionForm
          mode="create"
          csrf={csrf}
          occasion={occasion}
          draftId={draft.id}
          timezone={timezone}
          sportHint={sportHintOf(slugs)}
          venueName={draftVenue?.name ?? theme[0]?.name ?? null}
          venueBusinessId={draft.venueBusinessId ?? null}
          locale={await getLocale()}
          currency={draft.currency}
          currencyDigits={currencyDigits(draft.currency)}
        />
      </div>
    );
  }

  // The Theme the card carried, and the kind, shown above each kind's own form.
  const themePanel =
    theme.length === 0 ? null : (
      <section aria-labelledby="theme-heading" className={glassPanel()}>
        <h2 id="theme-heading" className="type-h3">
          {t('themeHeading')}
        </h2>
        <ul className="flex flex-col gap-1 text-sm" data-testid="draft-theme">
          {theme.map((product) => (
            <li key={product.id}>
              <span className="font-semibold">{product.name}</span>
              {product.priceMinor === null
                ? null
                : ` · ${formatMoney(product.priceMinor, product.currency, locale)}`}
            </li>
          ))}
        </ul>
      </section>
    );

  // TASK-259 · `EVT-24`: Set Up a Date opens the Date's own first screen.
  if (draft !== null && draft.type === 'date' && kinds.includes('date')) {
    const [tDate, timezone] = await Promise.all([
      getTranslations('events.dateCreate'),
      getTimeZone(),
    ]);
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h1 className="type-h1 text-pretty">{tDate('heading')}</h1>
          <p className="text-foreground-muted">{tDate('intro')}</p>
          <p className="type-caption text-foreground-muted">
            <span data-testid="event-kind">{t('type.date')}</span>
          </p>
        </div>
        {themePanel}
        <DateCreateForm
          csrf={csrf}
          draftId={draft.id}
          timezone={timezone}
          venueName={draftVenue?.name ?? theme[0]?.name ?? null}
          matchName={draft.match == null ? null : (draft.match.displayName ?? t('yourMatch'))}
        />
      </div>
    );
  }

  // TASK-258 · `EVT-24`: Create Meetup Event opens the Meetup's own first screen.
  if (draft !== null && draft.type === 'meetup' && kinds.includes('meetup')) {
    const [tMeetup, timezone, topicList, rules, flags] = await Promise.all([
      getTranslations('events.meetupCreate'),
      getTimeZone(),
      topics().catch(() => []),
      eventFormRules(),
      myFlagsOf(['meetup_rsvp', 'meetup_tickets']),
    ]);
    const ticketGate = (await gateAll(['event.ticketing']))['event.ticketing'];
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h1 className="type-h1 text-pretty">{tMeetup('heading')}</h1>
          <p className="text-foreground-muted">{tMeetup('intro')}</p>
          <p className="type-caption text-foreground-muted">
            <span data-testid="event-kind">{t('type.meetup')}</span>
          </p>
        </div>
        {themePanel}
        <MeetupCreateForm
          csrf={csrf}
          draftId={draft.id}
          timezone={timezone}
          venueName={draftVenue?.name ?? theme[0]?.name ?? null}
          topics={topicList.map((topic) => ({ id: topic.id, name: topic.name }))}
          maxTopics={rules?.maxTopics ?? 5}
          rsvpOpen={flags.meetup_rsvp}
          ticketsOpen={flags.meetup_rsvp && flags.meetup_tickets && ticketGate === 'allow'}
        />
      </div>
    );
  }

  return (
    // TASK-117s PR-2: the kit's hero headline over floating glass panels.
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-h1 text-pretty">{t('heading')}</h1>
        <p className="text-foreground-muted">{t('intro')}</p>
      </div>

      {draftId !== undefined && draft === null ? (
        <output className={glassPanel({ className: 'block text-sm' })}>{t('draftMissing')}</output>
      ) : null}

      {draft?.match == null ? null : (
        // P69/P72 · `DATE-6`: a Suggest a Date draft names the match it is for;
        // that person becomes the Date Event's participant when it is created.
        <p className="text-sm" data-testid="draft-match">
          {t('dateWith', { name: draft.match.displayName ?? t('yourMatch') })}
        </p>
      )}

      {theme.length === 0 ? null : (
        <section aria-labelledby="theme-heading" className={glassPanel()}>
          <h2 id="theme-heading" className="type-h3">
            {t('themeHeading')}
          </h2>
          <ul className="flex flex-col gap-1 text-sm" data-testid="draft-theme">
            {theme.map((product) => (
              <li key={product.id}>
                <span className="font-semibold">{product.name}</span>
                {product.priceMinor === null
                  ? null
                  : ` · ${formatMoney(product.priceMinor, product.currency, locale)}`}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(draftVenue ?? bookableVenue) === null ? null : (
        <p className="text-sm" data-testid="preselected-venue">
          <span className="text-foreground-muted">{t('venueHeading')}: </span>
          <Link
            href={`/biz/${(draftVenue ?? bookableVenue)?.slug ?? ''}`}
            className="underline underline-offset-4"
          >
            {(draftVenue ?? bookableVenue)?.name}
          </Link>
        </p>
      )}

      {kinds.length === 0 ? (
        <div className={glassPanel()}>
          <p className="text-sm">
            {draft !== null && upgradable.includes(draft.type)
              ? t('upgrade', { kind: t(`type.${draft.type}`) })
              : upgradable.length > 0
                ? t('upgrade', { kind: upgradable.map((kind) => t(`type.${kind}`)).join(' / ') })
                : t('noKinds')}
          </p>
          <Button asChild variant="secondary" className="self-start">
            <Link href="/">{t('backToFeed')}</Link>
          </Button>
        </div>
      ) : (
        <>
          {draft === null && upgradable.length > 0 ? (
            /*
             * Some kinds are included and some are not: say which, quoted, so
             * "Event" is not read as every event (prod walk, 2026-11-23).
             */
            <p className="text-xs text-foreground-muted">
              {t('upgradeOthers', {
                kinds: upgradable.map((kind) => `“${t(`type.${kind}`)}”`).join(', '),
                count: upgradable.length,
              })}
            </p>
          ) : null}
          <NewEventForm
            csrf={csrf}
            kinds={kinds}
            initialKind={initialKind}
            draftId={draft?.id}
            venueBusinessId={draft === null ? bookableVenue?.id : undefined}
          />
        </>
      )}
    </div>
  );
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
