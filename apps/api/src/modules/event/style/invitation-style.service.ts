/**
 * The Invitation Style of a Meetup Event (TASK-172 · `EVT-15`; PRD §12
 * q1261, q1272, q1273; PDD §8.13).
 *
 * - **Read** by whoever may see the event: the style **resolved** — the
 *   colours from the preset or the hue, the text colour computed
 *   (`resolveColours`, AA by construction), the poster drawn.
 * - **Saved** by an editor of a Meetup while `invitation_style` is on. A
 *   template, a preset colour, a font and an effect are free; a custom poster
 *   or a custom hue also needs `event.invitation_style.custom`, asked here as
 *   a peek (the route's `@Requires` is the Meetup's own key).
 *
 * ## The poster
 *
 * An uploaded poster is stored by id and **checked when drawn**, not when
 * saved: it is shown only if `MEDIA_CARDS` answers it (approved), it is not
 * sensitive, it is public (a CDN `url`), and it belongs to **this** event
 * (`ownerType: 'event'`, `ownerId` = the event). So a saved id that names
 * somebody else's picture draws nothing, and a poster still in moderation
 * appears the moment it is approved — the editor need not save again.
 * Otherwise the template's artwork, or nothing.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  resolveColours,
  type EventInvitationStyle,
  type InvitationPoster,
  type InvitationStyleView,
  type InvitationStyleWrite,
  type InvitationTemplateList,
  type MediaView,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import {
  drawableUnasked,
  MEDIA_CARDS,
  type MediaCardsPort,
} from '../../content/media/media-cards.port.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { EventAccess } from '../access/event-access.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EVENT_AUDIT_ACTIONS, EVENT_ENTITY_TYPES } from '../event.constants.js';
import { EventRejectedError } from '../event-errors.js';
import type { EventInvitationStyleRow } from './invitation-style.entity.js';
import { InvitationStyleStore, type TemplateFilter } from './invitation-style.store.js';

/** The most templates one library read answers. */
export const TEMPLATE_LIST_LIMIT = 60;

export interface StyleActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

@Injectable()
export class InvitationStyleService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: EventAccess,
    private readonly store: InvitationStyleStore,
    private readonly flags: FlagsService,
    private readonly resolver: EntitlementResolver,
    private readonly audit: AuditService,
    @Optional() @Inject(MEDIA_CARDS) private readonly cards?: MediaCardsPort,
  ) {}

  /** The library. Empty while `invitation_style` is off. */
  async templates(filter: Omit<TemplateFilter, 'limit'>): Promise<InvitationTemplateList> {
    if (!(await this.flags.isOn('invitation_style'))) return { items: [] };
    const rows = await this.store.templates({ ...filter, limit: TEMPLATE_LIST_LIMIT });
    return {
      items: rows.map((row) => ({
        id: row.id,
        occasion: row.occasion,
        moods: row.moods,
        art: row.art,
        palette: row.palette,
        font: row.font,
        effect: row.effect,
      })),
    };
  }

  /** What the event looks like, for whoever may see it (`viewerId` null: signed out). */
  async view(
    viewerId: string | null,
    eventId: string,
    entitlement: EntitlementContext | undefined,
  ): Promise<EventInvitationStyle> {
    const event = await this.access.loadVisible(viewerId, eventId);
    if (!(await this.open(event))) return { open: false, custom: false, style: null };
    const editor = viewerId !== null && (await this.access.canEdit(viewerId, event));
    const custom = editor && entitlement !== undefined && (await this.allowsCustom(entitlement));
    const row = await this.store.styleOf(eventId);
    return { open: true, custom, style: row === undefined ? null : await this.resolve(event, row) };
  }

  /** An editor saves the style. */
  async save(
    actor: StyleActor,
    eventId: string,
    input: InvitationStyleWrite,
  ): Promise<InvitationStyleView> {
    const event = await this.access.loadEditable(actor.userId, eventId);
    if (!(await this.open(event))) throw new EventRejectedError('not_found', 'No such event.');

    if (
      (input.posterMediaId !== null || input.customHue !== null) &&
      !(await this.allowsCustom(actor.entitlement))
    ) {
      throw new EventRejectedError(
        'capability',
        'A custom poster or colour is not part of your plan.',
        {
          featureKey: 'event.invitation_style.custom',
          reason: 'plan',
        },
      );
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      if (
        input.templateId !== null &&
        (await this.store.activeTemplate(input.templateId, manager)) === undefined
      ) {
        throw new EventRejectedError('invalid', 'That template is no longer offered.');
      }
      const before = await this.store.styleOf(eventId, manager);
      const row = await this.store.save(
        {
          eventId,
          templateId: input.templateId,
          posterMediaId: input.posterMediaId,
          palette: input.palette,
          customHue: input.customHue,
          font: input.font,
          effect: input.effect,
          updatedBy: actor.userId,
        },
        manager,
      );
      await this.audit.record(
        {
          actorId: actor.userId,
          action: EVENT_AUDIT_ACTIONS.styleSet,
          entityType: EVENT_ENTITY_TYPES.event,
          entityId: eventId,
          before: before === undefined ? null : projectStyle(before),
          after: projectStyle(row),
        },
        manager,
      );
      return row;
    });
    return this.resolve(event, saved);
  }

  /* ------------------------------------------------------------------ helpers */

  private async open(event: EventRow): Promise<boolean> {
    return event.type === 'meetup' && this.flags.isOn('invitation_style');
  }

  private async allowsCustom(entitlement: EntitlementContext): Promise<boolean> {
    const decision = await this.resolver.can(entitlement, 'event.invitation_style.custom', {
      consume: false,
    });
    return decision.allowed;
  }

  private async resolve(
    event: EventRow,
    row: EventInvitationStyleRow,
  ): Promise<InvitationStyleView> {
    const colours = resolveColours({ palette: row.palette, customHue: row.customHue });
    return {
      templateId: row.templateId,
      palette: row.palette,
      customHue: row.customHue,
      poster: await this.posterOf(event, row),
      ...colours,
      font: row.font,
      effect: row.effect,
    };
  }

  private async posterOf(event: EventRow, row: EventInvitationStyleRow): Promise<InvitationPoster> {
    if (row.posterMediaId !== null && this.cards !== undefined) {
      const view = drawableUnasked(
        (await this.cards.cardsFor([row.posterMediaId])).get(row.posterMediaId),
      );
      if (view !== undefined && view.ownerType === 'event' && view.ownerId === event.id) {
        const url = publicUrl(view, ['medium', 'large', 'small', 'thumb']);
        if (url !== null) {
          return {
            kind: 'media',
            mediaId: row.posterMediaId,
            url,
            animatedUrl: publicUrl(view, ['animated']),
          };
        }
      }
    }
    if (row.templateId !== null) {
      const template = await this.store.template(row.templateId);
      if (template !== undefined) return { kind: 'art', art: template.art };
    }
    return { kind: 'none' };
  }
}

/** The first of `names` with a CDN `url` — never a signed one, which expires. */
function publicUrl(
  view: MediaView,
  names: readonly (keyof MediaView['variants'])[],
): string | null {
  for (const name of names) {
    const variant = view.variants[name];
    if (variant !== undefined && 'url' in variant && typeof variant.url === 'string')
      return variant.url;
  }
  return null;
}

function projectStyle(row: EventInvitationStyleRow): Record<string, unknown> {
  return {
    templateId: row.templateId,
    posterMediaId: row.posterMediaId,
    palette: row.palette,
    customHue: row.customHue,
    font: row.font,
    effect: row.effect,
  };
}
