'use client';

import {
  occasionsForVenue,
  type EventOccasion,
  type FeedProduct,
  type GateOutcome,
  type ProductCardAction,
} from '@jeiger/contracts';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type ElementType,
  type ReactNode,
} from 'react';
import { cn } from '../lib/cn.js';
import { formatMoney } from '../lib/money.js';
import { Badge } from './badge.js';
import { Icon, type IconName } from './icon.js';
import { IconButton } from './icon-button.js';
import { ReactionIcon } from './reaction-icon.js';

/**
 * `FeedProduct` and `ProductCardAction` are the wire shapes from
 * `@jeiger/contracts` (feature map §6), so the web card, the native card and
 * the API all agree on one payload and one action vocabulary. The card decides
 * nothing about them; the caller does.
 */
export type { FeedProduct, ProductCardAction };

/**
 * Which of the card's actions this viewer may perform.
 *
 * `GateOutcome` from `@jeiger/contracts`, so the map the API already sends on
 * every masonry page (`MasonryPageSchema.actions`, resolved once per page
 * rather than once per card) drops straight in after `gateOutcome`. An action
 * absent from the map renders normally — the ungated ones (`open`, `share`,
 * `visit`, `like`, `wishlist`, `rate`) have no entry to look up, and a card
 * that hard-coded which entries have a gate is the branch that goes stale the
 * day one gains one.
 *
 * | Outcome | What the card does |
 * | --- | --- |
 * | `allow` / absent | renders the entry |
 * | `upgrade` | renders it, marked, and still fires `onAction` |
 * | `hide` | renders nothing |
 *
 * The card decides none of this. It is the `<Gate>` split, expressed as data
 * so one menu can hold nine entries with nine different answers.
 */
export type ProductCardAvailability = Partial<Record<ProductCardAction, GateOutcome>>;

/** The two children of the card's Create Event submenu. */
export type CreateEventAction = Extract<
  ProductCardAction,
  'create-meetup-event' | 'create-date-event'
>;

export interface ProductCardProps {
  product: FeedProduct;
  onAction?: (action: ProductCardAction, product: FeedProduct) => void;
  /**
   * Where the card's title links. Given one, the title is an anchor rather than
   * a button — so the card is a real link: middle-clickable, copyable, and
   * crawlable on a public feed. The `BusinessCard` arrangement.
   */
  href?: string;
  /**
   * What that anchor renders as. Defaults to `'a'`; `apps/web` passes
   * `next/link` so the feed soft-navigates and keeps its scroll position.
   *
   * A prop rather than an import, because this package may not depend on a
   * framework — `apps/mobile` renders the native card and `apps/admin` renders
   * this one under a different router.
   */
  linkComponent?: ElementType;
  /** See {@link ProductCardAvailability}. Absent means every action renders. */
  available?: ProductCardAvailability;
  /**
   * Suffix for an entry the viewer would have to upgrade for, e.g. `Upgrade`.
   * `null` draws no suffix: the entry still renders and `onAction` still fires,
   * for a caller whose answer to the press says it all (signed out, the press
   * goes to sign-in; TASK-144).
   */
  upgradeLabel?: string | null;
  /**
   * TASK-193 (PRD §12 q1302): why Gift this cannot be used on this card — e.g.
   * "This shop isn't set up for gifts yet" for a business that cannot be paid
   * out. Given, the entry is drawn `aria-disabled` with the sentence inside it,
   * still focusable so a keyboard or screen-reader user reaches the reason, and
   * a press fires nothing. Ignored while `available.gift` is `hide`.
   */
  giftUnavailable?: string;
  /**
   * TASK-200 (PRD §12 q1254): why a Create Event child cannot be used by this
   * viewer — "Turn on Date Mode to set up a date". Everyone sees Create Event
   * and both its children (owner, 2026-10-26); a child `can()` refused for a
   * reason the viewer cannot pay their way past is drawn like an unpayable
   * Gift this: `aria-disabled`, focusable, the sentence inside it, and a press
   * that fires nothing. Given, it wins over `available`'s `hide` for that child.
   */
  createEventUnavailable?: Partial<Record<CreateEventAction, string>>;
  /**
   * TASK-251 (PRD §12 q1479): a venue's card adds **Host a Party** and, at a
   * sports venue, **Get a Friendly Game Going** to Create Event
   * (`occasionsForVenue(product.venueKind)`). Both start a Meetup, so they
   * share Create Meetup Event's gate, Upgrade mark and refusal sentence.
   * Absent, the entries are not drawn.
   */
  onOccasion?: (occasion: EventOccasion, product: FeedProduct) => void;
  /** The entries' labels; English when absent. */
  occasionLabels?: Partial<Record<EventOccasion, string>>;
  /** Reflected on the Like item, so the card can show server state. */
  liked?: boolean;
  /** Reflected on the Wishlist item. */
  wishlisted?: boolean;
  /**
   * Keep the overlay actions visible. Touch surfaces have no hover, so the
   * mobile kit renders them permanently.
   */
  revealed?: boolean;
  /** 3D tilt on pointer move. Off for touch layouts and long lists. */
  tilt?: boolean;
  /**
   * Heading level for the product name.
   *
   * A card does not know how deep it sits, and a document whose levels skip is
   * a real navigation failure for a screen reader (WCAG 1.3.1). The caller —
   * which does know — says so: `2` for a feed directly under the page's `h1`,
   * `3` inside a titled section.
   */
  headingLevel?: 2 | 3 | 4;
  className?: string;
  /** Slot for a caller-supplied badge — an entitlement or moderation marker. */
  children?: ReactNode;
}

/**
 * The masonry product card (feature map §6).
 *
 * Carries the four card affordances the feature map names: **Share** and
 * **Visit Site** as overlay icons, and a meatball menu holding **Like**,
 * **Wishlist**, **Rate**, **Gift this** and **Create Event**, a submenu of
 * **Create Meetup Event** and **Set Up a Date** (PRD §12 q1290, which brought
 * the submenu back over q1250's two top-level entries).
 *
 * ## What changed from the imported design, and why
 *
 * The imported card is a `<div onClick>` with `<button>`s inside it, revealed
 * only on `:hover`, and a meatball "menu" that is a plain absolutely-positioned
 * div. None of that is reachable without a mouse.
 *
 * Here:
 *
 * - The product name is a real button and the card's only primary action; a
 *   `::after` overlay stretches it across the card, so the whole surface is
 *   clickable while there is exactly one thing in the tab order for "open this".
 * - The overlay actions reveal on `group-hover` **and** `group-focus-within`,
 *   so tabbing into the card shows them rather than moving focus to something
 *   invisible.
 * - The meatball is a Radix menu: Escape closes it, arrows move through it,
 *   typeahead works, and focus returns to the trigger.
 * - The tilt is expressed as two custom properties consumed by CSS, so the
 *   `prefers-reduced-motion` rule that zeroes `--tilt-max` disables it without
 *   the component knowing (WCAG 2.3.3).
 */
export function ProductCard({
  product,
  onAction,
  href,
  linkComponent,
  available,
  upgradeLabel = 'Upgrade',
  giftUnavailable,
  createEventUnavailable,
  onOccasion,
  occasionLabels,
  liked,
  wishlisted,
  revealed,
  tilt = true,
  headingLevel = 3,
  className,
  children,
}: ProductCardProps) {
  const Heading = `h${headingLevel}` as const;
  const Link: ElementType = linkComponent ?? 'a';

  /** `hide` removes the entry; anything else renders it. */
  const shows = (action: ProductCardAction): boolean => available?.[action] !== 'hide';
  /** `upgrade` renders the entry with a marker and still fires `onAction`. */
  const upgrades = (action: ProductCardAction): boolean => available?.[action] === 'upgrade';
  /** The marker an `upgrade` entry carries, unless the caller asked for none. */
  const mark = (action: ProductCardAction): ReactNode =>
    upgrades(action) && upgradeLabel !== null ? <UpgradeMark label={upgradeLabel} /> : null;
  const [menuOpen, setMenuOpen] = useState(false);
  const [tiltVars, setTiltVars] = useState<CSSProperties>({});
  const cardRef = useRef<HTMLDivElement>(null);

  const fire = useCallback(
    (action: ProductCardAction) => () => onAction?.(action, product),
    [onAction, product],
  );

  /**
   * Like and Wishlist are toggles (q1292), so pressing one keeps the menu open:
   * the person sees the heart pop or the bookmark fill where they pressed, and
   * can press again to take it back. An `upgrade` entry leaves the menu as any
   * other press does — it goes to sign-in or says what the plan lacks.
   */
  const toggleInPlace = useCallback(
    (action: 'like' | 'wishlist') => (event: Event) => {
      if (available?.[action] !== 'upgrade') event.preventDefault();
      onAction?.(action, product);
    },
    [available, onAction, product],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!tilt || event.pointerType !== 'mouse' || !cardRef.current) return;
      const bounds = cardRef.current.getBoundingClientRect();
      // −1…1 across each axis; CSS multiplies by --tilt-max to get degrees.
      const x = ((event.clientX - bounds.left) / bounds.width - 0.5) * 2;
      const y = ((event.clientY - bounds.top) / bounds.height - 0.5) * 2;
      setTiltVars({ '--jg-tilt-x': `${-y}`, '--jg-tilt-y': `${x}` } as CSSProperties);
    },
    [tilt],
  );

  const resetTilt = useCallback(() => setTiltVars({}), []);

  const shown = revealed || menuOpen;
  const price = formatMoney(product.priceMinor, product.currency);
  const marker = product.sponsored ? 'Sponsored' : product.featured ? 'Featured' : null;
  /** A Create Event child is drawn when it shows, or when it has a reason not to work. */
  const offers = (action: CreateEventAction): boolean =>
    createEventUnavailable?.[action] !== undefined || shows(action);
  /** TASK-251: the venue's own entries, drawn where Create Meetup Event is. */
  const occasions =
    onOccasion === undefined || !offers('create-meetup-event')
      ? []
      : occasionsForVenue(product.venueKind);
  const createEvent = offers('create-meetup-event') || offers('create-date-event');
  /*
   * Any menu entry this viewer will see. With none, the trigger is not drawn:
   * a button that opens an empty menu is a control that does nothing.
   */
  const menu = shows('like') || shows('wishlist') || shows('rate') || shows('gift') || createEvent;
  /*
   * `text-inherit`: the base layer paints every `a` with `--color-link` (ember),
   * which is unreadable over a photograph. The title takes the card's bone, over
   * the scrim, like `EventCard`'s (TASK-117n, WCAG 1.4.3).
   */
  const titleClassName = cn(
    'jg-stretched line-clamp-2 text-left text-inherit hover:text-inherit',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
  );

  return (
    <article
      data-slot="product-card"
      className={cn('jg-masonry-item group perspective-scene', className)}
      onPointerMove={handlePointerMove}
      onPointerLeave={resetTilt}
    >
      <div
        ref={cardRef}
        style={tiltVars}
        className={cn(
          'jg-tilt relative isolate overflow-hidden rounded-card bg-surface-muted text-bone',
          'shadow-sm transition-shadow duration-(--dur-base)',
          'group-hover:shadow-lg group-focus-within:shadow-lg',
          shown && 'shadow-lg',
        )}
      >
        {/*
          TASK-132 · a flex column, so the text band below is an ordinary flex
          item at the bottom rather than `absolute`. The title's stretched
          link measures its `::after` against the nearest *positioned*
          ancestor: while the band was `absolute`, that was the band itself,
          and only its bottom strip was clickable — the photo, most of the
          card, opened nothing. Now it is this frame, the whole card.
        */}
        <div
          className="jg-aspect relative flex w-full flex-col justify-end bg-surface-muted bg-cover bg-center"
          style={
            {
              '--jg-aspect': String(product.aspect ?? 1.25),
              ...(product.imageUrl ? { backgroundImage: `url("${product.imageUrl}")` } : {}),
            } as CSSProperties
          }
        >
          {product.imageUrl ? null : (
            <span className="jg-placeholder absolute inset-0 grid place-items-center type-label text-foreground-subtle">
              product image
            </span>
          )}

          {/* Scrim: the title and price sit on an arbitrary photograph, so the
              contrast has to come from the card, not from luck (WCAG 1.4.3). */}
          <span aria-hidden="true" className="jg-card-scrim absolute inset-0" />

          {marker ? (
            <Badge
              tone={product.sponsored ? 'glass' : 'solid'}
              mono
              size="sm"
              className={cn(
                'absolute top-3 left-3 rounded-xs transition-opacity duration-(--dur-fast)',
                'group-hover:opacity-0 group-focus-within:opacity-0',
                shown && 'opacity-0',
              )}
            >
              {marker}
            </Badge>
          ) : null}

          {children}

          <div
            className={cn(
              'absolute top-2.5 right-2.5 z-20 flex gap-1.5',
              'opacity-0 transition-[opacity,transform] duration-(--dur-base) ease-out',
              '-translate-y-1.5',
              'group-hover:translate-y-0 group-hover:opacity-100',
              'group-focus-within:translate-y-0 group-focus-within:opacity-100',
              shown && 'translate-y-0 opacity-100',
              'motion-reduce:transition-none',
            )}
          >
            {/*
              q987 · a sponsored card's call-tracking number, the first overlay
              action: the number is the campaign's, never the listing's own, so
              a call to it is counted for the advertiser.
            */}
            {product.callHref === undefined ? null : (
              <IconButton label={`Call ${product.business}`} variant="glass" size="sm" asChild>
                <a href={product.callHref} data-slot="product-call">
                  <Icon name="phone" />
                </a>
              </IconButton>
            )}
            {shows('share') ? (
              <IconButton
                label={`Share ${product.name}`}
                variant="glass"
                size="sm"
                onClick={fire('share')}
              >
                <Icon name="share" />
              </IconButton>
            ) : null}
            {shows('visit') ? (
              <IconButton
                label={`Visit ${product.business}'s site`}
                variant="glass"
                size="sm"
                onClick={fire('visit')}
              >
                <Icon name="external-link" />
              </IconButton>
            ) : null}

            {menu ? (
              <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenu.Trigger asChild>
                  <IconButton
                    label={`More actions for ${product.name}`}
                    variant="glass"
                    size="sm"
                    active={menuOpen}
                  >
                    <Icon name="more-horizontal" />
                  </IconButton>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={8}
                    className="jg-menu"
                    onCloseAutoFocus={(event) => event.preventDefault()}
                  >
                    {shows('like') ? (
                      <DropdownMenu.CheckboxItem
                        checked={liked ?? false}
                        onSelect={toggleInPlace('like')}
                        className="jg-menu-item"
                      >
                        <ReactionIcon kind="like" active={liked ?? false} />
                        {liked ? 'Liked' : 'Like'}
                        {mark('like')}
                      </DropdownMenu.CheckboxItem>
                    ) : null}
                    {shows('wishlist') ? (
                      <DropdownMenu.CheckboxItem
                        checked={wishlisted ?? false}
                        onSelect={toggleInPlace('wishlist')}
                        className="jg-menu-item"
                      >
                        <ReactionIcon kind="wishlist" active={wishlisted ?? false} />
                        {wishlisted ? 'Wishlisted' : 'Wishlist'}
                        {mark('wishlist')}
                      </DropdownMenu.CheckboxItem>
                    ) : null}
                    {shows('rate') ? (
                      <DropdownMenu.Item onSelect={fire('rate')} className="jg-menu-item">
                        <Icon name="star" className="size-4" />
                        Rate
                        {mark('rate')}
                      </DropdownMenu.Item>
                    ) : null}
                    {/* `HOME-5`'s Gift this. Gated twice — the `gift_this` flag
                      and `can('gift.send')` — and both arrive here already
                      resolved, as one `hide` or `upgrade`. */}
                    {shows('gift') && giftUnavailable !== undefined ? (
                      // q1302: drawn and explained, but inert. `aria-disabled`
                      // rather than Radix's `disabled`, which would also take
                      // it out of keyboard reach — and with it the reason.
                      <DropdownMenu.Item
                        aria-disabled="true"
                        onSelect={(event) => event.preventDefault()}
                        className="jg-menu-item"
                      >
                        <Icon name="gift" className="size-4" />
                        <span className="flex flex-col">
                          <span>Gift this</span>
                          <span className="type-caption">{giftUnavailable}</span>
                        </span>
                      </DropdownMenu.Item>
                    ) : shows('gift') ? (
                      <DropdownMenu.Item onSelect={fire('gift')} className="jg-menu-item">
                        <Icon name="gift" className="size-4" />
                        Gift this
                        {mark('gift')}
                      </DropdownMenu.Item>
                    ) : null}

                    {createEvent ? <DropdownMenu.Separator className="jg-menu-separator" /> : null}

                    {/* q1290 (owner, 2026-10-25): one Create Event submenu, each
                      child gated on its own key and carrying its own Upgrade
                      mark. q1254 (owner, 2026-10-26): every viewer sees it, so
                      a child the caller gives a reason for is drawn disabled
                      rather than dropped. Radix gives the keys: ArrowRight
                      opens it, ArrowLeft and Escape close it. */}
                    {createEvent ? (
                      <DropdownMenu.Sub>
                        <DropdownMenu.SubTrigger className="jg-menu-item">
                          <Icon name="calendar-plus" className="size-4" />
                          Create Event
                          <Icon name="chevron-down" className="ml-auto size-4 -rotate-90" />
                        </DropdownMenu.SubTrigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.SubContent sideOffset={4} className="jg-menu">
                            {CREATE_EVENT_CHILDREN.map(({ action, label, icon, tone }) => {
                              const reason = createEventUnavailable?.[action];
                              if (reason !== undefined) {
                                // q1254: drawn with its reason and inert, as an
                                // unpayable Gift this is (q1302).
                                return (
                                  <DropdownMenu.Item
                                    key={action}
                                    aria-disabled="true"
                                    onSelect={(event) => event.preventDefault()}
                                    className="jg-menu-item"
                                  >
                                    <Icon name={icon} className="size-4" />
                                    <span className="flex flex-col">
                                      <span>{label}</span>
                                      <span className="type-caption">{reason}</span>
                                    </span>
                                  </DropdownMenu.Item>
                                );
                              }
                              return shows(action) ? (
                                <DropdownMenu.Item
                                  key={action}
                                  onSelect={fire(action)}
                                  className={cn('jg-menu-item', tone)}
                                >
                                  <Icon name={icon} className="size-4" />
                                  {label}
                                  {mark(action)}
                                </DropdownMenu.Item>
                              ) : null;
                            })}
                            {occasions.map((occasion) => {
                              const { icon, label } = OCCASION_ENTRIES[occasion];
                              const text = occasionLabels?.[occasion] ?? label;
                              const reason = createEventUnavailable?.['create-meetup-event'];
                              if (reason !== undefined) {
                                return (
                                  <DropdownMenu.Item
                                    key={occasion}
                                    aria-disabled="true"
                                    onSelect={(event) => event.preventDefault()}
                                    className="jg-menu-item"
                                    data-occasion={occasion}
                                  >
                                    <Icon name={icon} className="size-4" />
                                    <span className="flex flex-col">
                                      <span>{text}</span>
                                      <span className="type-caption">{reason}</span>
                                    </span>
                                  </DropdownMenu.Item>
                                );
                              }
                              return (
                                <DropdownMenu.Item
                                  key={occasion}
                                  onSelect={() => onOccasion?.(occasion, product)}
                                  className="jg-menu-item"
                                  data-occasion={occasion}
                                >
                                  <Icon name={icon} className="size-4" />
                                  {text}
                                  {mark('create-meetup-event')}
                                </DropdownMenu.Item>
                              );
                            })}
                          </DropdownMenu.SubContent>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Sub>
                    ) : null}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            ) : null}
          </div>

          {/* `flex-wrap` and a 5rem basis: on a narrow card (two columns at
              320 px) the price drops under the title instead of squeezing it
              to a letter per line (TASK-117n). */}
          {/* `z-1` without a position: a flex item honours `z-index`, which
              lifts the band over the scrim while leaving the frame as its link's
              containing block. The action buttons stay above it at `z-20`. */}
          <div className="jg-card-text-scrim z-1 flex flex-wrap items-end justify-between gap-2.5 px-3.5 pt-10 pb-3">
            <div className="min-w-0 flex-1 basis-20">
              <Heading className="type-body-sm font-display font-semibold tracking-tight">
                {/*
                  The overlay makes the whole card clickable while keeping a
                  single, well-named entry in the tab order. It covers the
                  frame (the band is not positioned), and the band's `z-1`
                  keeps it under the action buttons at `z-20`, which must stay
                  clickable.

                  An anchor when the caller gave an `href`, so the feed is a
                  page of real links; a button otherwise, so a card in a picker
                  that navigates nowhere is not a link to `#`.
                */}
                {href === undefined ? (
                  <button type="button" onClick={fire('open')} className={titleClassName}>
                    {product.name}
                  </button>
                ) : (
                  <Link href={href} onClick={fire('open')} className={titleClassName}>
                    {product.name}
                  </Link>
                )}
              </Heading>
              <p className="type-caption truncate text-regolith-800">{product.business}</p>
              {product.promotion === undefined ? null : (
                // q996 · the creative's own words, under the product they promote.
                <div data-slot="product-promotion" className="mt-1">
                  <p className="type-caption line-clamp-2 font-medium">
                    {product.promotion.headline}
                  </p>
                  {product.promotion.coBrandLabel === undefined ? null : (
                    <p className="type-caption flex items-center gap-1.5 truncate text-regolith-800">
                      {/* q998 · the partner's logo; decorative, the label names it. */}
                      {product.promotion.coBrandLogoUrl === undefined ? null : (
                        <img
                          src={product.promotion.coBrandLogoUrl}
                          alt=""
                          loading="lazy"
                          data-slot="product-co-brand-logo"
                          className="size-4 shrink-0 rounded-xs object-contain"
                        />
                      )}
                      {product.promotion.coBrandLabel}
                    </p>
                  )}
                </div>
              )}
            </div>
            <span className="jg-price type-price shrink-0 rounded-sm px-2 py-1.5">{price}</span>
          </div>
        </div>
      </div>
    </article>
  );
}

/** Create Event's children, in menu order. Set Up a Date wears Date Mode's UV. */
const CREATE_EVENT_CHILDREN: readonly {
  readonly action: CreateEventAction;
  readonly label: string;
  readonly icon: IconName;
  readonly tone?: string;
}[] = [
  { action: 'create-meetup-event', label: 'Create Meetup Event', icon: 'users' },
  { action: 'create-date-event', label: 'Set Up a Date', icon: 'calendar-heart', tone: 'text-uv' },
];

/** TASK-251 · the venue entries, after Create Event's two children. */
const OCCASION_ENTRIES: Readonly<
  Record<EventOccasion, { readonly icon: IconName; readonly label: string }>
> = {
  party: { icon: 'party-popper', label: 'Host a Party' },
  game: { icon: 'trophy', label: 'Get a Friendly Game Going' },
};

/**
 * The marker on a menu entry the viewer would have to upgrade for.
 *
 * Text rather than a colour, and inside the entry rather than replacing it: the
 * entry stays selectable and `onAction` still fires, so the caller shows the
 * upgrade path it knows about. A disabled entry with no explanation is the
 * thing `gateOutcome`'s three-way split exists to avoid.
 */
function UpgradeMark({ label }: { label: string }) {
  return <span className="type-caption ml-auto pl-3 text-foreground-muted">{label}</span>;
}
