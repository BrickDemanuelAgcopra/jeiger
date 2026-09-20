/**
 * A group's logo and website (P82 · `PAGE-1`; feature map §25 row 4).
 *
 * Small, because P42 built most of the row: the name, the description, the
 * cover (§25's "header") and the social links are already `PATCH /groups/:id`'s
 * and are **not** gated — a group with no plan still has a name. These two are
 * what `can('branding')` adds.
 *
 * **The logo must already be a photo of this group**, for the reason a
 * listing's must be its own: an id from another group's album would render
 * their image here. `MEDIA_LOOKUP` answers, and a failed lookup is a refusal.
 *
 * **The website goes through the sponsor link's rule.** A group's website and a
 * sponsor's link are the same kind of thing — an outbound URL an organizer
 * types onto a public page — so they share `sponsor.url_policy` and
 * `isProductUrlAllowed` rather than growing a third URL checker.
 */

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { isProductUrlAllowed, type ConfigContext } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { GroupEvents } from '../group.events.js';
import { GroupStore } from '../group.store.js';

export interface GroupBrandingWrite {
  readonly logoMediaId?: string | null;
  readonly websiteUrl?: string | null;
}

export interface GroupBrandingView {
  readonly logoMediaId: string | null;
  readonly websiteUrl: string | null;
}

@Injectable()
export class GroupBrandingService {
  constructor(
    private readonly groups: GroupStore,
    private readonly config: ConfigStore,
    private readonly events: GroupEvents,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
  ) {}

  async set(
    groupId: string,
    write: GroupBrandingWrite,
    actorId: string,
  ): Promise<GroupBrandingView> {
    const row = await this.groups.findById(groupId);
    if (row === null || row === undefined) throw new NotFoundException('No such group.');

    if (write.logoMediaId != null) {
      const owned = new Set(await this.media.mediaIdsFor('group', groupId, 'image'));
      if (!owned.has(write.logoMediaId)) {
        throw new BadRequestException({
          message: 'That photo does not belong to this group.',
          fieldErrors: [
            {
              path: 'logoMediaId',
              code: 'media_not_owned',
              message: 'A logo has to be one of this group’s own photos.',
            },
          ],
        });
      }
    }

    if (write.websiteUrl != null) await this.assertUrlAllowed(write.websiteUrl, {});

    await this.groups.update(groupId, {
      ...(write.logoMediaId === undefined ? {} : { logoMediaId: write.logoMediaId }),
      ...(write.websiteUrl === undefined ? {} : { websiteUrl: write.websiteUrl }),
    });
    await this.announce(groupId, actorId);

    return this.read(groupId);
  }

  /** Never gated — a lapsed group must be able to take its own branding down. */
  async clear(groupId: string, actorId: string): Promise<void> {
    await this.groups.update(groupId, { logoMediaId: null, websiteUrl: null });
    await this.announce(groupId, actorId);
  }

  async read(groupId: string): Promise<GroupBrandingView> {
    const row = await this.groups.findById(groupId);
    if (row === null || row === undefined) throw new NotFoundException('No such group.');
    return { logoMediaId: row.logoMediaId, websiteUrl: row.websiteUrl };
  }

  private async assertUrlAllowed(url: string, context: ConfigContext): Promise<void> {
    const policy = await this.config.get('sponsor.url_policy', context);
    if (!isProductUrlAllowed(url, policy)) {
      throw new BadRequestException({
        message: 'That link is not allowed.',
        fieldErrors: [
          { path: 'websiteUrl', code: 'url_not_allowed', message: 'That link is not allowed.' },
        ],
      });
    }
  }

  /** The index carries a group's logo on a card, so the CDC consumers hear about it. */
  private async announce(groupId: string, actorId: string): Promise<void> {
    await this.events.updated({ groupId, change: 'branding', actorId });
  }
}
