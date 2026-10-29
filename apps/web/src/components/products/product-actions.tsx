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

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ProductCardAction, ProductCardAvailability } from '@jeiger/ui';
import { Button, CreateEventMenu, Icon } from '@jeiger/ui';

import { createEventDraft, dateInvitees, recordProductAction } from '@/actions/product.actions';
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
}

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
}: ProductActionsProps): React.JSX.Element {
  const giftReasonId = useId();
  const t = useTranslations('products.actions');
  const tFeed = useTranslations('feed');
  const router = useRouter();
  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'error' }>({
    text: '',
    tone: 'info',
  });
  const [liked, setLiked] = useState(false);
  const [wishlisted, setWishlisted] = useState(false);
  const [sharing, setSharing] = useState<ShareTarget | null>(null);
  const [choosing, setChoosing] = useState<DateInviteeChoice | null>(null);
  const [pending, startTransition] = useTransition();

  const shows = (action: ProductCardAction): boolean => availability[action] !== 'hide';
  const upgrades = (action: ProductCardAction): boolean => availability[action] === 'upgrade';

  /** `upgrade`: an account signed out, the plan's sentence signed in. */
  const blocked = (action: ProductCardAction): boolean => {
    if (!upgrades(action)) return false;
    if (!signedIn) router.push(signInHref as Parameters<typeof router.push>[0]);
    else setStatus({ text: tFeed('upgradeToCreate'), tone: 'error' });
    return true;
  };

  const formFor = (type: string): FormData => {
    const form = new FormData();
    form.set(CSRF_FIELD, csrf);
    form.set('productId', productId);
    form.set('type', type);
    return form;
  };

  const toggle = (type: 'like' | 'wishlist'): void => {
    if (blocked(type)) return;
    const set = type === 'like' ? setLiked : setWishlisted;
    const was = type === 'like' ? liked : wishlisted;
    set(!was);
    startTransition(async () => {
      const outcome = await recordProductAction(undefined, formFor(type));
      if (outcome.ok) {
        setStatus({ text: type === 'like' ? tFeed('liked') : tFeed('wishlisted'), tone: 'info' });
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

  const startEvent = (type: 'meetup' | 'date', matchId?: string): void => {
    const form = formFor(type);
    if (matchId !== undefined) form.set('matchId', matchId);
    startTransition(async () => {
      const outcome = await createEventDraft(undefined, form);
      setChoosing(null);
      if (outcome.ok) {
        router.push(`/events/new?draft=${outcome.data.id}`);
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
    startTransition(async () => {
      const invitees = await dateInvitees();
      if (invitees.length === 0) {
        startEvent('date');
        return;
      }
      setChoosing({ productId, productName, invitees });
    });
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
            <Icon name="heart" />
            {liked ? t('liked') : t('like')}
            {mark('like')}
          </Button>
        ) : null}
        {shows('wishlist') ? (
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={wishlisted}
            disabled={pending}
            onClick={() => toggle('wishlist')}
          >
            <Icon name="bookmark" />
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
              router.push(`/gifts/new?productId=${encodeURIComponent(productId)}`);
            }}
          >
            <Icon name="gift" />
            {t('gift')}
            {mark('gift')}
          </Button>
        ) : null}
        {/* q1290: one Create Event menu, as on the card; each child keeps its
          own gate and mark, and the menu is absent when neither shows. */}
        <CreateEventMenu
          label={t('createEvent')}
          disabled={pending}
          meetup={
            shows('create-meetup-event')
              ? {
                  label: t('meetup'),
                  mark: mark('create-meetup-event'),
                  onSelect: () => {
                    if (blocked('create-meetup-event')) return;
                    startEvent('meetup');
                  },
                }
              : null
          }
          date={
            shows('create-date-event')
              ? { label: t('date'), mark: mark('create-date-event'), onSelect: startDate }
              : null
          }
        />
      </div>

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
