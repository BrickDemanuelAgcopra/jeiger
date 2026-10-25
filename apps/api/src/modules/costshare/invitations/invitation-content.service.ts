/**
 * What an invitation shows, gathered once for the form and the message
 * (`CS-4`, `CS-5`; PDD §8.4; ADR-054).
 *
 * > "The public form route renders event summary, product pictures (Date
 * > Events), apportionment table and the three actions"
 *
 * Every fact comes from its owner's exported surface — the event's title and
 * time from `EVENT_NEGOTIATION`, the venue's name from `VenueService`, the
 * organizer's name from `PROFILE_NAMES`, a product from `ProductService.getPublic`
 * and its picture from `MEDIA_CARDS` — so this module reads no other module's
 * table.
 *
 * ## Pictures are public CDN URLs or nothing
 *
 * `MEDIA_CARDS` answers an approved item with a CDN `url` when it is published
 * and a short-TTL `signedUrl` when it is not. An email is read hours or days
 * after it is sent, so a signed URL would be a broken image by then — and a
 * bearer token for a private object sitting in somebody's mailbox. Only `url`
 * is used; a product without one is listed by name with no picture.
 *
 * Products are shown **for Date Events only**, which is what `CS-4` says
 * ("product pictures for Date Events"); a Meetup Event's invitation carries the
 * summary and the table (PRD §12 q246).
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  MEDIA_VARIANT_NAMES,
  type ApportionmentRow,
  type InvitationProduct,
  type MediaVariantName,
  type MediaView,
} from '@jeiger/contracts';

import { ProductRejectedError, ProductService } from '../../business/products/product.service.js';
import { VenueService } from '../../business/venue/venue.service.js';
import {
  drawableUnasked,
  MEDIA_CARDS,
  type MediaCardsPort,
} from '../../content/media/media-cards.port.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type InvitationFacts,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import {
  EVENT_INVITATION_STYLE,
  type EventInvitationStylePort,
  type InvitationStyleColours,
} from '../../event/style/event-invitation-style.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';

/** Middle of the ladder first: big enough for an email, small enough to load. */
const EMAIL_VARIANT_ORDER: readonly MediaVariantName[] = ['medium', 'small', 'large', 'thumb'];

const NO_FACTS: InvitationFacts = {
  title: null,
  description: null,
  startsAt: null,
  durationMin: null,
  timezone: null,
};

export interface InvitationContent {
  readonly facts: InvitationFacts;
  /** TASK-172 · `EVT-15`: the event's Invitation Style colours, or null for the site's own. */
  readonly style: InvitationStyleColours | null;
  readonly organizerName: string;
  readonly venue: { readonly id: string; readonly name: string } | null;
  readonly products: readonly InvitationProduct[];
}

@Injectable()
export class InvitationContentService {
  private readonly logger = new Logger(InvitationContentService.name);

  constructor(
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    @Inject(MEDIA_CARDS) private readonly media: MediaCardsPort,
    private readonly products: ProductService,
    private readonly venues: VenueService,
    @Optional()
    @Inject(EVENT_INVITATION_STYLE)
    private readonly styles?: EventInvitationStylePort,
  ) {}

  async gather(event: NegotiationSnapshot): Promise<InvitationContent> {
    const [facts, organizerName, venue, products, style] = await Promise.all([
      this.events.invitationFacts(event.eventId),
      this.nameOf(event.organizerUserId, 'The organizer'),
      this.venueOf(event.venueBusinessId),
      event.type === 'date' ? this.productsOf(event.themeProductIds) : Promise.resolve([]),
      this.styles?.coloursFor(event.eventId) ?? Promise.resolve(null),
    ]);
    return { facts: facts ?? NO_FACTS, organizerName, venue, products, style };
  }

  /** A display name, or the fallback when the account has none (or is gone). */
  async nameOf(userId: string | null, fallback: string): Promise<string> {
    if (userId === null) return fallback;
    const names = await this.names.displayNamesOf([userId]);
    return names.get(userId) ?? fallback;
  }

  async venueOf(
    businessId: string | null,
  ): Promise<{ readonly id: string; readonly name: string } | null> {
    if (businessId === null) return null;
    const profile = await this.venues.bookingProfile(businessId);
    return profile === undefined ? null : { id: profile.id, name: profile.name };
  }

  private async productsOf(productIds: readonly string[]): Promise<InvitationProduct[]> {
    const rows = await Promise.all(
      productIds.map(async (id) => {
        try {
          return await this.products.getPublic(id);
        } catch (error) {
          // A product withdrawn since the event was made is simply not shown.
          if (error instanceof ProductRejectedError) return undefined;
          throw error;
        }
      }),
    );
    const live = rows.filter((row): row is NonNullable<typeof row> => row !== undefined);

    const firstImages = live
      .map((row) => row.images[0])
      .filter((id): id is string => id !== undefined);
    let cards = new Map<string, MediaView>();
    if (firstImages.length > 0) {
      try {
        cards = await this.media.cardsFor(firstImages);
      } catch (error) {
        // Pictures are the garnish; an invitation without them still goes out.
        this.logger.warn(
          'could not resolve invitation product images: ' +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }

    return live.map((row) => {
      const imageId = row.images[0];
      return {
        id: row.id,
        name: row.name,
        priceMinor: row.priceMinor === null ? null : Number(row.priceMinor),
        currency: row.priceMinor === null ? null : row.currency,
        imageUrl: imageId === undefined ? null : publicImageUrl(cards.get(imageId)),
      };
    });
  }
}

/**
 * The first published (CDN) variant in email order, or `null`. Never a signed
 * URL, and never a sensitive picture: an email has no cover to put over it, so
 * the product goes out without its image (q633).
 */
export function publicImageUrl(view: MediaView | undefined): string | null {
  const drawable = drawableUnasked(view);
  if (drawable === undefined) return null;
  const ordered = [
    ...EMAIL_VARIANT_ORDER,
    ...MEDIA_VARIANT_NAMES.filter((name) => !EMAIL_VARIANT_ORDER.includes(name)),
  ];
  for (const name of ordered) {
    const url = drawable.variants[name]?.url;
    if (url !== undefined) return url;
  }
  return null;
}

/**
 * Minor units as a display string in that currency — `1250 EUR` → `€12.50`.
 *
 * The decimal is built with integer arithmetic and handed to `Intl` as a
 * *string*, which ECMA-402 formats exactly, so no amount passes through a float.
 */
export function formatMinor(minor: number, currency: string): string {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const whole = BigInt(Math.abs(Math.trunc(minor)));
  const scale = 10n ** BigInt(digits);
  const decimal =
    digits === 0
      ? `${whole}`
      : `${whole / scale}.${(whole % scale).toString().padStart(digits, '0')}`;
  return format.format(`${minor < 0 ? '-' : ''}${decimal}` as Intl.StringNumericLiteral);
}

/** One apportionment row as a message prints it. */
export interface TableLine {
  readonly name: string;
  readonly pctText: string;
  readonly amountText: string;
}

export function tableLines(rows: readonly ApportionmentRow[], currency: string): TableLine[] {
  return rows.map((row) => ({
    name: row.name,
    pctText: row.pct === null ? 'Decided by the game' : `${row.pct}%`,
    amountText: row.amountMinor === null ? '—' : formatMinor(row.amountMinor, currency),
  }));
}
