'use client';

/**
 * Every `HOME-2`/`HOME-3` card action as a button on the product page
 * (`HOME-8`, TASK-132).
 *
 * The same Server Actions the masonry card presses (`recordProductAction`,
 * `createEventDraft`, `dateInvitees`) and the same dialogs (Share, the Date
 * Event's "who is it with?"), drawn from the same `ProductCardAvailability` the
 * feed computes — `hide` draws nothing, `upgrade` leads to sign-in (signed
 * out, unmarked, TASK-144a) or draws the button marked and says the plan does
 * not include it (signed in).
 *
 * **Rate** goes to the review composer on this page rather than opening a star
 * dialog: the page already carries the whole review (stars, words, photos), and
 * a second, smaller composer for the same review would be the worse of two
 * (the phone's product screen's reasoning).
 */

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { CreateEventAction, ProductCardAction, ProductCardAvailability } from '@jeiger/ui';
import { Button, CreateEventMenu, Icon, ReactionIcon, type CreateEventMenuChild } from '@jeiger/ui';
import { occasionsForVenue, type EventOccasion, type VenueKind } from '@jeiger/contracts';

import {
  createEventDraft,
  dateInvitees,
  recordProductAction,
  setProductToggle,
} from '@/actions/product.actions';
import { createSignInHref, occasionSignInHref } from '@/lib/create-event-view';
import { CSRF_FIELD } from '@/lib/csrf-field';
import { DateInviteeDialog, type DateInviteeChoice } from '@/components/feed/date-invitee-dialog';
import { FeedStatus } from '@/components/feed/feed-status';
import { ShareDialog, type ShareTarget } from '@/components/feed/share-dialog';

export interface ProductActionsProps {
  readonly csrf: string;
  readonly signedIn: boolean;
  readonly productId: string;
  readonly productName: string;
  readonly availability: ProductCardAvailability;
  readonly share: { readonly url: string; readonly appUrl: string };
  /** The product's own site, else its listing's; `null` draws no Visit. */
  readonly visitUrl: string | null;
  /** This page as a sign-in destination, for an `upgrade` signed out. */
  readonly signInHref: string;
  /**
   * TASK-193 (PRD §12 q1302): why Gift this cannot be used for this shop. Given,
   * the button is `aria-disabled`, still focusable, described by the sentence,
   * and does nothing. Absent — including when payability is unknown (q1304) —
   * Gift this is drawn as before.
   */
  readonly giftUnavailable?: string;
  /**
   * TASK-294 (`BIZ-12` C): the combination chosen on the page. Gift this
   * carries it to the checkout, whose quote reads that combination's price on
   * the server; Wishlist stores it on the entry; Create Event makes the event
   * from it, and the estimate prices it.
   */
  readonly variantId?: string;
  /**
   * TASK-200 (PRD §12 q1254): why `can()` refused a Create Event child for a
   * reason no upgrade reaches. Given, the child is drawn disabled with it.
   */
  readonly createUnavailable?: Partial<Record<CreateEventAction, string>>;
  /**
   * The child a signed-out press asked for: `?create=` after sign-in (q1254).
   * Arriving with it **creates nothing**: a GET must not spend a Free plan's
   * `events.per_month` on a draft (prod operator, #171 review). It draws a
   * one-press prompt — "Set up a date with <product>? [Continue]" — and the
   * press runs the child, its own gate first.
   */
  readonly resume?: CreateEventAction | EventOccasion;
  /**
   * TASK-251b (PRD §12 q1479): the listing is a venue. Create Event then adds
   * Host a Party and, at a sports venue, Get a Friendly Game Going — both a
   * Meetup, so under Create Meetup Event's gate, mark and refusal.
   */
  readonly venueKind?: VenueKind;
  /** The viewer's own state from the product view (q1292); false signed out. */
  readonly initialLiked?: boolean;
  readonly initialWished?: boolean;
  /** The people who like it, or `null` when the view did not say. */
  readonly likeCount?: number | null;
}

/** No Create Event child refused: one object, so the default is stable. */
const NONE_REFUSED: Partial<Record<CreateEventAction, string>> = {};

export function ProductActions({
  csrf,
  signedIn,
  productId,
  productName,
  availability,
  share,
  visitUrl,
  signInHref,
  giftUnavailable,
  variantId,
  createUnavailable = NONE_REFUSED,
  resume,
  venueKind,
  initialLiked = false,
  initialWished = false,
  likeCount: initialLikeCount = null,
}: ProductActionsProps): React.JSX.Element {
  const giftReasonId = useId();
  const t = useTranslations('products.actions');
  const tFeed = useTranslations('feed');
  const router = useRouter();
  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'error' }>({
    text: '',
    tone: 'info',
  });
  const [liked, setLiked] = useState(initialLiked);
  const [wishlisted, setWishlisted] = useState(initialWished);
  const [likeCount, setLikeCount] = useState(initialLikeCount);
  const [sharing, setSharing] = useState<ShareTarget | null>(null);
  const [choosing, setChoosing] = useState<DateInviteeChoice | null>(null);
  const [pending, startTransition] = useTransition();

  const shows = (action: ProductCardAction): boolean => availability[action] !== 'hide';
  const upgrades = (action: ProductCardAction): boolean => availability[action] === 'upgrade';

  /**
   * `upgrade`: an account signed out, the plan's sentence signed in. A Create
   * Event child signs in to come back to its own create flow (q1254).
   */
  const blocked = (action: ProductCardAction): boolean => {
    if (!upgrades(action)) return false;
    if (!signedIn) {
      const href =
        action === 'create-meetup-event' || action === 'create-date-event'
          ? createSignInHref(productId, action)
          : signInHref;
      router.push(href as Parameters<typeof router.push>[0]);
    } else setStatus({ text: tFeed('upgradeToCreate'), tone: 'error' });
    return true;
  };

  const formFor = (type: string): FormData => {
    const form = new FormData();
    form.set(CSRF_FIELD, csrf);
    form.set('productId', productId);
    form.set('type', type);
    return form;
  };

  /**
   * A real toggle (q1292): optimistic, `PUT` to turn it on and `DELETE` to take
   * it back, reverted on failure. The like count is the server's answer, so it
   * is people, not presses.
   */
  const toggle = (type: 'like' | 'wishlist'): void => {
    if (blocked(type)) return;
    const set = type === 'like' ? setLiked : setWishlisted;
    const was = type === 'like' ? liked : wishlisted;
    set(!was);
    const form = new FormData();
    form.set(CSRF_FIELD, csrf);
    form.set('productId', productId);
    form.set('kind', type);
    form.set('on', String(!was));
    // TASK-294: the wish names the combination chosen on the page.
    if (type === 'wishlist' && variantId !== undefined) form.set('variantId', variantId);
    startTransition(async () => {
      const outcome = await setProductToggle(undefined, form);
      if (outcome.ok) {
        if (outcome.data.kind === 'like') setLikeCount(outcome.data.likeCount);
        const text =
          type === 'like'
            ? was
              ? tFeed('unliked')
              : tFeed('liked')
            : was
              ? tFeed('unwishlisted')
              : tFeed('wishlisted');
        setStatus({ text, tone: 'info' });
        return;
      }
      set(was);
      setStatus({
        text: outcome.code === 'rate_limited' ? tFeed('likeLimitReached') : outcome.message,
        tone: 'error',
      });
    });
  };

  const visit = (): void => {
    if (visitUrl === null) return;
    // Opened before the counter answers: a popup opened after an `await` is
    // blocked, and a dead counter never costs the click (TASK-101p).
    globalThis.open(visitUrl, '_blank', 'noopener,noreferrer');
    startTransition(async () => {
      await recordProductAction(undefined, formFor('visit'));
    });
  };

  const startEvent = (
    type: 'meetup' | 'date',
    matchId?: string,
    occasion?: EventOccasion,
  ): void => {
    const form = formFor(type);
    if (matchId !== undefined) form.set('matchId', matchId);
    // TASK-294: the event is made from the combination chosen on the page.
    if (variantId !== undefined) form.set('variantId', variantId);
    startTransition(async () => {
      const outcome = await createEventDraft(undefined, form);
      setChoosing(null);
      if (outcome.ok) {
        router.push(
          occasion === undefined
            ? `/events/new?draft=${outcome.data.id}`
            : `/events/new?draft=${outcome.data.id}&occasion=${occasion}`,
        );
        return;
      }
      setStatus({
        text: outcome.code === 'plan' ? tFeed('upgradeToCreate') : outcome.message,
        tone: 'error',
      });
    });
  };

  const startDate = (): void => {
    if (blocked('create-date-event')) return;
    // Unreachable from the menu, which draws a refused child inert; `resume`
    // can still name one, and says why rather than doing nothing.
    if (refused('create-date-event')) return;
    startTransition(async () => {
      const invitees = await dateInvitees();
      if (invitees.length === 0) {
        startEvent('date');
        return;
      }
      setChoosing({ productId, productName, invitees });
    });
  };

  /** A child `can()` refused outright: its sentence, in the status line. */
  const refused = (action: CreateEventAction): boolean => {
    const reason = createUnavailable[action];
    if (reason === undefined) return false;
    setStatus({ text: reason, tone: 'error' });
    return true;
  };

  const startMeetup = (): void => {
    if (blocked('create-meetup-event') || refused('create-meetup-event')) return;
    startEvent('meetup');
  };

  /** TASK-251b: a party or a game is a Meetup, behind its gate; signed out it resumes here. */
  const startOccasion = (occasion: EventOccasion): void => {
    if (upgrades('create-meetup-event') && !signedIn) {
      router.push(occasionSignInHref(productId, occasion) as Parameters<typeof router.push>[0]);
      return;
    }
    if (blocked('create-meetup-event') || refused('create-meetup-event')) return;
    startEvent('meetup', undefined, occasion);
  };

  /*
   * q1254: back from sign-in with `?create=`, the child is one press away —
   * never run on arrival, because creating a draft spends quota and a link
   * must not. The parameter is dropped at once, so a reload does not prompt
   * again.
   */
  const [prompting, setPrompting] = useState<CreateEventAction | EventOccasion | null>(
    resume ?? null,
  );
  const replaced = useRef(false);
  useEffect(() => {
    if (resume === undefined || replaced.current) return;
    replaced.current = true;
    router.replace(
      `/products/${encodeURIComponent(productId)}` as Parameters<typeof router.replace>[0],
    );
  }, [resume, productId, router]);

  const continuePrompt = (): void => {
    const action = prompting;
    setPrompting(null);
    if (action === 'create-meetup-event') startMeetup();
    else if (action === 'create-date-event') startDate();
    else if (action === 'party' || action === 'game') startOccasion(action);
  };

  /**
   * Signed in, an `upgrade` button carries the plan's mark. Signed out it
   * carries none: the press goes to sign-in, which says it — as the card's
   * menu does (`upgradeLabel={null}`, owner, TASK-144/TASK-144a).
   */
  const mark = (action: ProductCardAction): React.ReactNode =>
    upgrades(action) && signedIn ? (
      <span className="type-caption text-foreground-muted">{tFeed('upgradeLabel')}</span>
    ) : null;

  /** A Create Event child: refused (with its reason), offered, or absent. */
  const child = (
    action: CreateEventAction,
    label: string,
    onSelect: () => void,
  ): CreateEventMenuChild | null => {
    const unavailable = createUnavailable[action];
    if (unavailable !== undefined) return { label, unavailable, onSelect };
    return shows(action) ? { label, mark: mark(action), onSelect } : null;
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {shows('share') ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setSharing({ productId, name: productName, ...share })}
          >
            <Icon name="share" />
            {t('share')}
          </Button>
        ) : null}
        {shows('visit') && visitUrl !== null ? (
          <Button variant="secondary" size="sm" onClick={visit}>
            <Icon name="external-link" />
            {t('visit')}
          </Button>
        ) : null}
        {shows('like') ? (
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={liked}
            disabled={pending}
            onClick={() => toggle('like')}
          >
            <ReactionIcon kind="like" active={liked} />
            {liked ? t('liked') : t('like')}
            {mark('like')}
          </Button>
        ) : null}
        {shows('like') && likeCount !== null ? (
          <span className="self-center text-sm text-foreground-muted" data-slot="like-count">
            {t('likeCount', { count: likeCount })}
          </span>
        ) : null}
        {shows('wishlist') ? (
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={wishlisted}
            disabled={pending}
            onClick={() => toggle('wishlist')}
          >
            <ReactionIcon kind="wishlist" active={wishlisted} />
            {wishlisted ? t('wishlisted') : t('wishlist')}
            {mark('wishlist')}
          </Button>
        ) : null}
        {shows('rate') ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (blocked('rate')) return;
              document.getElementById('write-review')?.scrollIntoView({ block: 'start' });
              document.getElementById('write-review')?.querySelector('input')?.focus();
            }}
          >
            <Icon name="star" />
            {t('rate')}
            {mark('rate')}
          </Button>
        ) : null}
        {shows('gift') && giftUnavailable !== undefined ? (
          // q1302: drawn and explained, but inert. `aria-disabled` rather than
          // `disabled`, which would take it out of the tab order with its reason.
          <span className="inline-flex flex-col gap-1">
            <Button
              variant="secondary"
              size="sm"
              aria-disabled="true"
              aria-describedby={giftReasonId}
              className="cursor-default text-foreground-muted"
              onClick={(event) => event.preventDefault()}
            >
              <Icon name="gift" />
              {t('gift')}
            </Button>
            <span id={giftReasonId} className="type-caption text-foreground-muted">
              {giftUnavailable}
            </span>
          </span>
        ) : shows('gift') ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (blocked('gift')) return;
              router.push(
                `/gifts/new?productId=${encodeURIComponent(productId)}${
                  variantId === undefined ? '' : `&variantId=${encodeURIComponent(variantId)}`
                }`,
              );
            }}
          >
            <Icon name="gift" />
            {t('gift')}
            {mark('gift')}
          </Button>
        ) : null}
        {/* q1290: one Create Event menu, as on the card; each child keeps its
          own gate and mark. q1254: every viewer sees it, and a child `can()`
          refused outright is drawn disabled with its reason. */}
        <CreateEventMenu
          label={t('createEvent')}
          disabled={pending}
          meetup={child('create-meetup-event', t('meetup'), startMeetup)}
          date={child('create-date-event', t('date'), startDate)}
          extras={occasionsForVenue(venueKind).flatMap((occasion) => {
            const entry = child('create-meetup-event', tFeed(`occasion.${occasion}`), () =>
              startOccasion(occasion),
            );
            return entry === null
              ? []
              : [
                  {
                    ...entry,
                    key: occasion,
                    icon: occasion === 'party' ? 'party-popper' : 'trophy',
                  },
                ];
          })}
        />
      </div>

      {prompting === null ? null : (
        <div
          data-slot="create-resume"
          className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3"
        >
          <p className="text-sm">
            {prompting === 'create-date-event'
              ? t('resumeDate', { product: productName })
              : prompting === 'party'
                ? t('resumeParty', { product: productName })
                : prompting === 'game'
                  ? t('resumeGame', { product: productName })
                  : t('resumeMeetup', { product: productName })}
          </p>
          <div className="flex gap-2">
            <Button size="sm" disabled={pending} onClick={continuePrompt}>
              {t('resumeContinue')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPrompting(null)}>
              {t('resumeDismiss')}
            </Button>
          </div>
        </div>
      )}

      <FeedStatus message={status.text} tone={status.tone} />

      <ShareDialog
        csrf={csrf}
        target={sharing}
        onOpenChange={(open) => {
          if (!open) setSharing(null);
        }}
      />
      {signedIn ? (
        <DateInviteeDialog
          choice={choosing}
          pending={pending}
          onChoose={(_productId, matchId) => startEvent('date', matchId)}
          onOpenChange={(open) => {
            if (!open) setChoosing(null);
          }}
        />
      ) : null}
    </div>
  );
}
