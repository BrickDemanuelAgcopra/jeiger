'use client';

/**
 * `BIZ-5`'s action row — feature map §9's twelve buttons plus the two JEIGER
 * adds.
 *
 * > "Call, Directions, Website, Message, Request Quote, Book appointment,
 * > Reserve, Join Waitlist, Order food, Save, Share, Check-in" · "NEW buttons:
 * > **Create Event here** (use as venue), **View products**"
 *
 * ## Which buttons exist is decided in `@jeiger/contracts`, not here
 *
 * `resolveBusinessActions` answers that, and it is shared with `apps/mobile`.
 * This component receives the outcomes and renders them. The split matters:
 * "does this listing take reservations" is a property of the listing and the
 * taxonomy, and a component that worked it out would be a second copy of the
 * rule that drifts from the first.
 *
 * ## Four outcomes, four renderings
 *
 * | Outcome | What renders |
 * | --- | --- |
 * | `allow` | the button |
 * | `upgrade` | the button, marked, linking to the upgrade path |
 * | `signin` | the button, linking to `/login?next=` |
 * | `hide` | nothing |
 *
 * `signin` is the one that is not a denial: the capability exists and the
 * viewer simply has no account yet. Hiding Save from a logged-out visitor would
 * teach them the feature does not exist; sending them to sign in and back tells
 * them what it is for.
 *
 * ## Order opens the Menu tab's Order panel (P98c)
 *
 * Order is keyed on the restaurant offering at least one ordering link
 * (`resolveBusinessActions`' `ordering` listing fact, PRD §12 q887), never on
 * the `delivery` attribute. It goes to `/biz/:slug/menu#order`, where each
 * link is its own button — "Order delivery", "Order takeout" — because a
 * restaurant may offer several and the guest must choose one before JEIGER
 * records a referral and sends them to the provider.
 *
 * **Request Quote and Book are built** (TASK-094c) and go to
 * `/biz/:slug/quote` and `/biz/:slug/book`, keyed on the `raq` and
 * `appointments` attributes — the business's own switches (accepting leads,
 * its appointment mode) are a second gate the API and the page ask (PRD §12
 * q530).
 *
 * **Reserve and Join Waitlist are built** (P81b) and go to
 * `/biz/:slug/reserve` and `/biz/:slug/waitlist`. They are still keyed on the
 * `reservations` and `waitlist` attributes, which `TAX-3` still seeds none of,
 * so an administrator catalogues one and the button appears with no
 * deployment. The restaurant's own switch (`reservation_settings.accepting`)
 * is a **second** gate, asked by the page itself — both stand, so a restaurant
 * taking bookings without the attribute takes them from a link and shows no
 * button (PRD §12 q542).
 */

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button, Icon, cn, type IconName } from '@jeiger/ui';
import {
  BUSINESS_ACTIONS,
  type BusinessAction,
  type BusinessActionOutcome,
} from '@jeiger/contracts';

import { analyticsLinkProps, type AnalyticsClickType } from '@/lib/analytics-links';
import { businessBookPath, businessQuotePath } from '@/lib/services-view';
import { CSRF_FIELD } from '@/lib/csrf-field';
import { addCollectionItem } from '@/actions/collection.actions';
import { FeedStatus } from '@/components/feed/feed-status';
import { MessageDialog } from '@/components/business/message-dialog';
import { ShareDialog, type ShareTarget } from '@/components/feed/share-dialog';

export interface BusinessActionsProps {
  readonly csrf: string;
  readonly businessId: string;
  readonly businessSlug: string;
  readonly businessName: string;
  readonly outcomes: Readonly<Record<BusinessAction, BusinessActionOutcome>>;
  /** `tel:`, built from the listing's number. */
  readonly callHref?: string | undefined;
  /** `geo:`, built by `directionsHref`. */
  readonly directionsHref?: string | undefined;
  readonly websiteHref?: string | undefined;
  /** The absolute URL of this listing page, for the share sheet. */
  readonly shareUrl: string;
  /** Where a `signin` outcome sends somebody back to. */
  readonly returnTo: string;
  /** The collection Save adds to — "Want to go", by `COL-1`'s default. */
  readonly saveCollectionId?: string | undefined;
  /** Already in a collection, so Save renders as Saved. */
  readonly saved: boolean;
  /**
   * §25's custom call to action, already resolved by `resolveCustomCta`.
   *
   * A **label over an action**, never a destination (PRD §12 q503). It renames
   * one of the buttons below and moves it to the front; it cannot add a button,
   * because the server already dropped a CTA naming an action this listing
   * cannot offer. So there is nothing this component has to decide — which is
   * what keeps the rule in one place.
   */
  readonly customCta?: { readonly action: BusinessAction; readonly label: string } | undefined;
}

/** The icon each action carries. Total, so a new action must state one. */
const ICONS = {
  call: 'phone',
  directions: 'navigation',
  website: 'globe',
  message: 'message-circle',
  request_quote: 'file-text',
  book: 'calendar-check',
  reserve: 'utensils',
  join_waitlist: 'list-ordered',
  order: 'shopping-bag',
  save: 'bookmark',
  share: 'share',
  check_in: 'qr-code',
  create_event: 'calendar-plus',
  view_products: 'package',
} as const satisfies Record<BusinessAction, IconName>;

/** The actions whose clicks §34 counts, and as what. */
const COUNTED: Partial<Record<BusinessAction, AnalyticsClickType>> = {
  call: 'business.call_click',
  directions: 'business.directions_click',
  website: 'business.website_click',
};

/** The message key for each action's label. Total, for the same reason. */
const LABELS = {
  call: 'call',
  directions: 'directions',
  website: 'website',
  message: 'message',
  request_quote: 'requestQuote',
  book: 'book',
  reserve: 'reserve',
  join_waitlist: 'joinWaitlist',
  order: 'order',
  save: 'save',
  share: 'share',
  check_in: 'checkIn',
  create_event: 'createEvent',
  view_products: 'viewProducts',
} as const satisfies Record<BusinessAction, string>;

export function BusinessActions({
  csrf,
  businessId,
  businessSlug,
  businessName,
  outcomes,
  callHref,
  directionsHref,
  websiteHref,
  shareUrl,
  returnTo,
  saveCollectionId,
  saved: initiallySaved,
  customCta,
}: BusinessActionsProps): React.JSX.Element {
  const t = useTranslations('business.actions');

  const [sharing, setSharing] = useState<ShareTarget | null>(null);
  const [messaging, setMessaging] = useState(false);
  const [saved, setSaved] = useState(initiallySaved);
  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'error' }>({
    text: '',
    tone: 'info',
  });
  const [, startTransition] = useTransition();

  function save(): void {
    if (saveCollectionId === undefined) {
      setStatus({ text: t('saveUnavailable'), tone: 'error' });
      return;
    }

    setSaved(true);

    const form = new FormData();
    form.set(CSRF_FIELD, csrf);
    form.set('collectionId', saveCollectionId);
    form.set('entityType', 'business');
    form.set('entityId', businessId);

    startTransition(async () => {
      const outcome = await addCollectionItem(undefined, form);
      if (outcome.ok) {
        setStatus({ text: t('saved'), tone: 'info' });
        return;
      }
      setSaved(false);
      setStatus({ text: outcome.message, tone: 'error' });
    });
  }

  /** The rendering for one action, or `null` when it is hidden. */
  function render(action: BusinessAction): React.JSX.Element | null {
    const outcome = outcomes[action];
    if (outcome === 'hide') return null;

    const promoted = customCta !== undefined && customCta.action === action;
    const label =
      action === 'save' && saved ? t('saved') : promoted ? customCta.label : t(LABELS[action]);
    const icon = <Icon name={ICONS[action]} className="size-4" />;

    if (outcome === 'signin') {
      return (
        <Item key={action}>
          <Button asChild variant="secondary" size="sm">
            <Link href={`/login?next=${encodeURIComponent(returnTo)}`}>
              {icon}
              {label}
            </Link>
          </Button>
        </Item>
      );
    }

    if (outcome === 'upgrade') {
      return (
        <Item key={action}>
          <Button asChild variant="secondary" size="sm">
            <Link href="/settings">
              {icon}
              {label}
              <span className="text-xs text-foreground-muted">{t('upgrade')}</span>
            </Link>
          </Button>
        </Item>
      );
    }

    /* The link actions: real anchors, so they are middle-clickable and copyable. */
    const href =
      action === 'call'
        ? callHref
        : action === 'directions'
          ? directionsHref
          : action === 'website'
            ? websiteHref
            : action === 'view_products'
              ? `/biz/${businessSlug}/products`
              : action === 'reserve'
                ? // P81b. Keyed on the `reservations` attribute, and the page
                  // asks the restaurant's own switch as well — both stand
                  // (PRD §12 q542).
                  `/biz/${businessSlug}/reserve`
                : action === 'join_waitlist'
                  ? `/biz/${businessSlug}/waitlist`
                  : action === 'request_quote'
                    ? // TASK-094c. Keyed on the `raq` attribute, and whether the
                      // business takes the request is the API's answer at the
                      // send — both stand (PRD §12 q530).
                      businessQuotePath(businessSlug)
                    : action === 'book'
                      ? // TASK-094c. Keyed on the `appointments` attribute; the
                        // page asks the business's own appointment mode.
                        businessBookPath(businessSlug)
                      : action === 'create_event'
                        ? // No draft is created: `POST /events/drafts` builds one from
                          // a *product*, and "Create Event here" starts from a venue.
                          // P52's form reads `venue` and preselects it.
                          `/events/new?venue=${encodeURIComponent(businessId)}`
                        : action === 'order'
                          ? // P98c. The Order panel on the Menu tab: one button per link.
                            `/biz/${businessSlug}/menu#order`
                          : undefined;

    if (href !== undefined) {
      const external = href.startsWith('http');
      // P89 · `ANA-1`: the three links §34 counts, by the delegated listener.
      const counted = COUNTED[action];
      const tracking = counted === undefined ? {} : analyticsLinkProps(counted, businessId);
      return (
        <Item key={action}>
          <Button asChild variant="secondary" size="sm">
            {external ? (
              <a
                href={href}
                target="_blank"
                rel="nofollow ugc noopener noreferrer"
                // q987 · the Website link hands a sponsored click's unit id on (`AdHandoff`).
                {...(action === 'website' ? { 'data-ad-handoff': businessId } : {})}
                {...tracking}
              >
                {icon}
                {label}
              </a>
            ) : href.startsWith('/') ? (
              <Link href={href}>
                {icon}
                {label}
              </Link>
            ) : (
              // `tel:` and `geo:`, which `next/link`'s typed routes reject and
              // which need no client-side navigation anyway.
              <a href={href} {...tracking}>
                {icon}
                {label}
              </a>
            )}
          </Button>
        </Item>
      );
    }

    const onClick =
      action === 'share'
        ? () =>
            // No `productId`: a listing has no `product_stats` row, so there
            // is nothing to count. See `ShareTarget`.
            setSharing({ name: businessName, url: shareUrl, appUrl: shareUrl })
        : action === 'message'
          ? () => setMessaging(true)
          : action === 'save'
            ? save
            : () => setStatus({ text: t('notAvailableYet'), tone: 'error' });

    return (
      <Item key={action}>
        <Button
          type="button"
          variant={action === 'save' && saved ? 'primary' : 'secondary'}
          size="sm"
          aria-pressed={action === 'save' ? saved : undefined}
          onClick={onClick}
        >
          {icon}
          {label}
        </Button>
      </Item>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {/*
        A real list, so a screen reader announces how many actions there are
        before somebody starts tabbing through them — the argument `FilterBar`
        in `@jeiger/ui` makes about a row of loose buttons.
      */}
      <ul aria-label={t('label')} className={cn('flex flex-wrap gap-2')}>
        {/*
          The promoted action first, then the catalogue in its own order. A
          custom CTA that a listing cannot offer never arrives here — the
          server's `resolveCustomCta` asks the same `resolveBusinessActions`
          this row renders from — so `orderedActions` cannot surface a button
          that would otherwise be hidden.
        */}
        {orderedActions(customCta?.action).map((action) => render(action))}
      </ul>

      <FeedStatus message={status.text} tone={status.tone} />

      <ShareDialog
        csrf={csrf}
        target={sharing}
        onOpenChange={(open) => {
          if (!open) setSharing(null);
        }}
      />

      <MessageDialog
        csrf={csrf}
        businessId={businessId}
        businessName={businessName}
        open={messaging}
        onOpenChange={setMessaging}
      />
    </div>
  );
}

function Item({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  return <li>{children}</li>;
}

/** `BUSINESS_ACTIONS`, with one action moved to the front. */
function orderedActions(promoted: BusinessAction | undefined): readonly BusinessAction[] {
  if (promoted === undefined) return BUSINESS_ACTIONS;
  return [promoted, ...BUSINESS_ACTIONS.filter((action) => action !== promoted)];
}
