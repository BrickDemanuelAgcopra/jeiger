import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useCallback, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { formatMoney } from '../lib/money.js';
import { Badge } from './badge.js';
import { Icon } from './icon.js';
import { IconButton } from './icon-button.js';

/**
 * A product as the feed renders it.
 *
 * `priceMinor` is an integer in the currency's minor unit — cents, pence, yen.
 * CLAUDE.md forbids floating-point money anywhere in JEIGER, and a card that
 * accepted `48.5` would be the place the rule first broke.
 */
export interface FeedProduct {
  id: string;
  name: string;
  business: string;
  priceMinor: number;
  /** ISO 4217, e.g. `USD`. */
  currency: string;
  imageUrl?: string;
  /** Height ÷ width. Drives the card's aspect box, which is what makes it masonry. */
  aspect?: number;
  featured?: boolean;
  sponsored?: boolean;
}

/** Everything a card can emit. The card decides nothing; the caller does. */
export type ProductCardAction =
  | 'open'
  | 'share'
  | 'visit'
  | 'like'
  | 'wishlist'
  | 'rate'
  | 'gift'
  | 'create-meetup-event'
  | 'create-date-event';

export interface ProductCardProps {
  product: FeedProduct;
  onAction?: (action: ProductCardAction, product: FeedProduct) => void;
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
 * **Wishlist**, **Rate**, **Gift this** and **Create Event ▸ Meetup Event /
 * Date Event**.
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
 *   typeahead works, focus returns to the trigger, and Create Event is a real
 *   submenu rather than a heading and two buttons.
 * - The tilt is expressed as two custom properties consumed by CSS, so the
 *   `prefers-reduced-motion` rule that zeroes `--tilt-max` disables it without
 *   the component knowing (WCAG 2.3.3).
 */
export function ProductCard({
  product,
  onAction,
  liked,
  wishlisted,
  revealed,
  tilt = true,
  headingLevel = 3,
  className,
  children,
}: ProductCardProps) {
  const Heading = `h${headingLevel}` as const;
  const [menuOpen, setMenuOpen] = useState(false);
  const [tiltVars, setTiltVars] = useState<CSSProperties>({});
  const cardRef = useRef<HTMLDivElement>(null);

  const fire = useCallback(
    (action: ProductCardAction) => () => onAction?.(action, product),
    [onAction, product],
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
        <div
          className="jg-aspect relative w-full bg-surface-muted bg-cover bg-center"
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
            <IconButton
              label={`Share ${product.name}`}
              variant="glass"
              size="sm"
              onClick={fire('share')}
            >
              <Icon name="share" />
            </IconButton>
            <IconButton
              label={`Visit ${product.business}'s site`}
              variant="glass"
              size="sm"
              onClick={fire('visit')}
            >
              <Icon name="external-link" />
            </IconButton>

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
                  <DropdownMenu.CheckboxItem
                    checked={liked ?? false}
                    onSelect={fire('like')}
                    className="jg-menu-item"
                  >
                    <Icon name="heart" className="size-4" />
                    {liked ? 'Liked' : 'Like'}
                  </DropdownMenu.CheckboxItem>
                  <DropdownMenu.CheckboxItem
                    checked={wishlisted ?? false}
                    onSelect={fire('wishlist')}
                    className="jg-menu-item"
                  >
                    <Icon name="bookmark" className="size-4" />
                    {wishlisted ? 'Wishlisted' : 'Wishlist'}
                  </DropdownMenu.CheckboxItem>
                  <DropdownMenu.Item onSelect={fire('rate')} className="jg-menu-item">
                    <Icon name="star" className="size-4" />
                    Rate
                  </DropdownMenu.Item>
                  <DropdownMenu.Item onSelect={fire('gift')} className="jg-menu-item">
                    <Icon name="gift" className="size-4" />
                    Gift this
                  </DropdownMenu.Item>

                  <DropdownMenu.Separator className="jg-menu-separator" />

                  <DropdownMenu.Sub>
                    <DropdownMenu.SubTrigger className="jg-menu-item">
                      <Icon name="calendar-plus" className="size-4" />
                      Create Event
                      <Icon name="chevron-down" className="ml-auto size-4 -rotate-90" />
                    </DropdownMenu.SubTrigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.SubContent sideOffset={4} className="jg-menu">
                        <DropdownMenu.Item
                          onSelect={fire('create-meetup-event')}
                          className="jg-menu-item"
                        >
                          <Icon name="users" className="size-4" />
                          Meetup Event
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          onSelect={fire('create-date-event')}
                          className="jg-menu-item text-uv"
                        >
                          <Icon name="calendar-heart" className="size-4" />
                          Date Event
                        </DropdownMenu.Item>
                      </DropdownMenu.SubContent>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Sub>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>

          <div className="absolute right-3.5 bottom-3 left-3.5 flex items-end justify-between gap-2.5">
            <div className="min-w-0">
              <Heading className="type-body-sm font-display font-semibold tracking-tight">
                <button
                  type="button"
                  onClick={fire('open')}
                  // The overlay makes the whole card clickable while keeping a
                  // single, well-named entry in the tab order. `z-10` puts it
                  // under the action buttons at `z-20`, which must stay clickable.
                  className={cn(
                    'jg-stretched line-clamp-2 text-left',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
                  )}
                >
                  {product.name}
                </button>
              </Heading>
              <p className="type-caption truncate text-regolith-800/80">{product.business}</p>
            </div>
            <span className="jg-price type-price shrink-0 rounded-sm px-2 py-1.5">{price}</span>
          </div>
        </div>
      </div>
    </article>
  );
}
