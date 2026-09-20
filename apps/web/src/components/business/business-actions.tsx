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
 * ## Three of them are not built yet, and none of them renders
 *
 * Request Quote, Book and Order depend on taxonomy attributes, and `TAX-3`
 * seeds none — so they are absent until an administrator catalogues the
 * attribute *and* the module behind them ships (P21's services marketplace). A
 * button that opened a flow the platform cannot complete is worse than its
 * absence, which is why the gate is data rather than a `TODO`.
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

    const label = action === 'save' && saved ? t('saved') : t(LABELS[action]);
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
                  : action === 'create_event'
                    ? // No draft is created: `POST /events/drafts` builds one from
                      // a *product*, and "Create Event here" starts from a venue.
                      // P52's form reads `venue` and preselects it.
                      `/events/new?venue=${encodeURIComponent(businessId)}`
                    : undefined;

    if (href !== undefined) {
      const external = href.startsWith('http');
      return (
        <Item key={action}>
          <Button asChild variant="secondary" size="sm">
            {external ? (
              <a href={href} target="_blank" rel="nofollow ugc noopener noreferrer">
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
              <a href={href}>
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
        {BUSINESS_ACTIONS.map((action) => render(action))}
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
