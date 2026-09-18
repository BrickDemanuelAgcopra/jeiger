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
 * | `type` | either, or a link | `meetup` or `date`, when there is no draft to say |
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
 * ## Gating
 *
 * `gateAll` over both creation keys, the decision `@Requires` makes on
 * `POST /events`: an allowed kind is a choice, a kind the viewer could upgrade
 * into is a note, anything else is not mentioned.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button, formatMoney } from '@jeiger/ui';
import { EVENT_DRAFT_FEATURE_KEYS, type EventDraftType } from '@jeiger/contracts';

import { NewEventForm } from '@/components/events/new-event-form';
import { business } from '@/lib/server/business';
import { gateAll } from '@/lib/server/can';
import { csrfToken } from '@/lib/server/csrf';
import { eventDraft, themeProducts } from '@/lib/server/events';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.new');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

const KINDS: readonly EventDraftType[] = ['meetup', 'date'];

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
  const venueId = first(query['venue']);
  const requestedType = first(query['type']);

  if (!signedIn) {
    const back = new URLSearchParams();
    if (draftId !== undefined) back.set('draft', draftId);
    if (venueId !== undefined) back.set('venue', venueId);
    const next = `/events/new${back.size === 0 ? '' : `?${back.toString()}`}`;
    redirect(`/login?next=${encodeURIComponent(next)}`);
  }

  const [draft, venue, gates, csrf] = await Promise.all([
    draftId === undefined ? null : eventDraft(draftId),
    venueId === undefined ? null : business(venueId),
    gateAll(KINDS.map((kind) => EVENT_DRAFT_FEATURE_KEYS[kind])),
    csrfToken(),
  ]);
  const theme = draft === null ? [] : await themeProducts(draft.themeProductIds);
  const draftVenue = draft?.venueBusinessId == null ? null : await business(draft.venueBusinessId);

  const allowed = KINDS.filter((kind) => gates[EVENT_DRAFT_FEATURE_KEYS[kind]] === 'allow');
  const upgradable = KINDS.filter((kind) => gates[EVENT_DRAFT_FEATURE_KEYS[kind]] === 'upgrade');
  const kinds = draft === null ? allowed : allowed.filter((kind) => kind === draft.type);
  const initialKind: EventDraftType =
    draft?.type ??
    (requestedType === 'date' || requestedType === 'meetup'
      ? kinds.includes(requestedType)
        ? requestedType
        : (kinds[0] ?? 'meetup')
      : (kinds[0] ?? 'meetup'));
  const bookableVenue = venue !== null && venue.venueBookable ? venue : null;

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="type-h1">{t('heading')}</h1>
        <p className="text-sm text-foreground-muted">{t('intro')}</p>
      </div>

      {draftId !== undefined && draft === null ? (
        <output className="block rounded-md border border-border p-3 text-sm">
          {t('draftMissing')}
        </output>
      ) : null}

      {draft?.match == null ? null : (
        // P69/P72 · `DATE-6`: a Suggest a Date draft names the match it is for;
        // that person becomes the Date Event's participant when it is created.
        <p className="text-sm" data-testid="draft-match">
          {t('dateWith', { name: draft.match.displayName ?? t('yourMatch') })}
        </p>
      )}

      {theme.length === 0 ? null : (
        <section aria-labelledby="theme-heading" className="flex flex-col gap-2">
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
        <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-5">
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
            <p className="text-xs text-foreground-muted">
              {t('upgrade', { kind: upgradable.map((kind) => t(`type.${kind}`)).join(' / ') })}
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
