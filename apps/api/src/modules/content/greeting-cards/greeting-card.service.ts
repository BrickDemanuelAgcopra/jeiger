/**
 * Digital greeting cards (TASK-176 · `EVT-17`; PRD §12 q1285).
 *
 * - **Drafts are their owner's.** Create, edit, delete and list need the
 *   account; nobody else reads a draft.
 * - **Moderation before it can be shared**: sharing runs the text through
 *   `POLICY_SCAN` and refuses a prohibited term; an edit of a shared card is
 *   scanned again, because what the link shows is what was just written.
 * - **The link**: 32 random bytes, base64url, answered once; only the SHA-256
 *   is kept. `viewShared` resolves it for anybody and records nothing — no
 *   count, no time, no viewer. Withdrawing ends it; sharing again mints a new
 *   one.
 *
 * Mutating routes carry `@Requires('greeting_card.create')`, which the
 * `greeting_cards` flag gates; reads say whether the composer is open.
 */

import { createHash, randomBytes } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  resolveColours,
  type GreetingCard,
  type GreetingCardList,
  type GreetingCardPublic,
  type GreetingCardShare,
  type GreetingCardWrite,
} from '@jeiger/contracts';
import { Repository } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { POLICY_SCAN, type PolicyScanPort } from '../../trust/policy/policy-scan.port.js';
import { GreetingCardRow } from './greeting-card.entity.js';

export type GreetingCardRejection = 'not_found' | 'invalid' | 'limit' | 'refused';

export class GreetingCardRejectedError extends Error {
  constructor(
    readonly reason: GreetingCardRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'GreetingCardRejectedError';
  }
}

/** The share link's token shape: 32 random bytes, base64url. */
export const GREETING_CARD_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export const hashCardToken = (token: string): string =>
  createHash('sha256').update(token, 'utf8').digest('hex');

export interface GreetingCardActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

const notFound = (): GreetingCardRejectedError =>
  new GreetingCardRejectedError('not_found', 'There is no such card.');

@Injectable()
export class GreetingCardService {
  constructor(
    @InjectRepository(GreetingCardRow) private readonly cards: Repository<GreetingCardRow>,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly resolver: EntitlementResolver,
    // Optional for the reason `ReviewService` gives: the indexer composes this
    // module without `TrustModule`, and never shares a card.
    @Optional() @Inject(POLICY_SCAN) private readonly policy?: PolicyScanPort,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async list(actor: GreetingCardActor): Promise<GreetingCardList> {
    const [rows, max, messageMax, open] = await Promise.all([
      this.cards.find({ where: { ownerUserId: actor.userId }, order: { updatedAt: 'DESC' } }),
      this.config.get('greeting_card.max_per_user'),
      this.config.get('greeting_card.message_max_length'),
      this.isOpen(actor),
    ]);
    return { open, items: rows.map(ownerView), max, messageMax };
  }

  async get(userId: string, id: string): Promise<GreetingCard> {
    return ownerView(await this.owned(userId, id));
  }

  /** The link's card, for anybody holding it. Records nothing about the viewer. */
  async viewShared(token: string): Promise<GreetingCardPublic> {
    if (!GREETING_CARD_TOKEN.test(token) || !(await this.flags.isOn('greeting_cards'))) {
      throw notFound();
    }
    const row = await this.cards.findOne({
      where: { shareTokenHash: hashCardToken(token), status: 'shared' },
    });
    if (row === null) throw notFound();
    return publicView(row);
  }

  /* ----------------------------------------------------------------- writes */

  async create(userId: string, write: GreetingCardWrite): Promise<GreetingCard> {
    await this.checkMessage(write.message);
    const [max, count] = await Promise.all([
      this.config.get('greeting_card.max_per_user'),
      this.cards.count({ where: { ownerUserId: userId } }),
    ]);
    if (count >= max) {
      throw new GreetingCardRejectedError(
        'limit',
        `You can keep ${String(max)} cards; delete one to make another.`,
        { max },
      );
    }
    const now = new Date();
    const row = await this.cards.save(
      this.cards.create({
        ownerUserId: userId,
        ...pieces(write),
        status: 'draft',
        shareTokenHash: null,
        sharedAt: null,
        createdAt: now,
        updatedAt: now,
      }),
    );
    return ownerView(row);
  }

  async update(userId: string, id: string, write: GreetingCardWrite): Promise<GreetingCard> {
    const row = await this.owned(userId, id);
    await this.checkMessage(write.message);
    // What the link shows is what was just written: a shared card is screened again.
    if (row.status === 'shared') await this.screen(write);
    Object.assign(row, pieces(write), { updatedAt: new Date() });
    return ownerView(await this.cards.save(row));
  }

  async remove(userId: string, id: string): Promise<void> {
    const row = await this.owned(userId, id);
    await this.cards.delete({ id: row.id });
  }

  /** Screen the text, then mint the link. A card already shared gets a new link. */
  async share(userId: string, id: string): Promise<GreetingCardShare> {
    const row = await this.owned(userId, id);
    await this.screen(row);
    const token = randomBytes(32).toString('base64url');
    row.status = 'shared';
    row.shareTokenHash = hashCardToken(token);
    row.sharedAt = new Date();
    row.updatedAt = row.sharedAt;
    await this.cards.save(row);
    const url = new URL('/c', await this.config.get('notification.web_base_url', {}));
    url.searchParams.set('t', token);
    return { url: url.toString() };
  }

  /** End the link. */
  async withdraw(userId: string, id: string): Promise<GreetingCard> {
    const row = await this.owned(userId, id);
    row.status = 'withdrawn';
    row.shareTokenHash = null;
    row.updatedAt = new Date();
    return ownerView(await this.cards.save(row));
  }

  /* ---------------------------------------------------------------- helpers */

  private async isOpen(actor: GreetingCardActor): Promise<boolean> {
    if (!(await this.flags.isOn('greeting_cards'))) return false;
    const decision = await this.resolver.can(actor.entitlement, 'greeting_card.create', {
      consume: false,
    });
    return decision.allowed;
  }

  private async owned(userId: string, id: string): Promise<GreetingCardRow> {
    const row = await this.cards.findOne({ where: { id, ownerUserId: userId } });
    if (row === null) throw notFound();
    return row;
  }

  private async checkMessage(message: string): Promise<void> {
    const max = await this.config.get('greeting_card.message_max_length');
    if (message.length > max) {
      throw new GreetingCardRejectedError(
        'invalid',
        `A message is at most ${String(max)} characters.`,
        {
          field: 'message',
          max,
        },
      );
    }
  }

  private async screen(
    card: Pick<GreetingCardWrite, 'message' | 'toName' | 'fromName'>,
  ): Promise<void> {
    // No scanner, no share: moderation before a link exists is the rule (q1285).
    if (this.policy === undefined) {
      throw new GreetingCardRejectedError(
        'refused',
        'Cards can’t be shared right now. Try again later.',
      );
    }
    const scan = await this.policy.scan({
      surface: 'greeting_card',
      fields: { message: card.message, toName: card.toName, fromName: card.fromName },
    });
    const term = scan.findings.find((finding) => finding.kind === 'prohibited_term');
    if (term !== undefined) {
      throw new GreetingCardRejectedError(
        'refused',
        'This card can’t be shared as written. Reword it and try again.',
        { field: term.field, problem: 'prohibited_term' },
      );
    }
  }
}

function pieces(
  write: GreetingCardWrite,
): Pick<
  GreetingCardRow,
  'art' | 'palette' | 'customHue' | 'font' | 'effect' | 'message' | 'toName' | 'fromName'
> {
  return {
    art: write.art,
    palette: write.palette,
    customHue: write.customHue,
    font: write.font,
    effect: write.effect,
    message: write.message,
    toName: write.toName,
    fromName: write.fromName,
  };
}

function publicView(row: GreetingCardRow): GreetingCardPublic {
  return {
    art: row.art,
    ...resolveColours({ palette: row.palette, customHue: row.customHue }),
    font: row.font,
    effect: row.effect,
    message: row.message,
    toName: row.toName,
    fromName: row.fromName,
  };
}

function ownerView(row: GreetingCardRow): GreetingCard {
  return {
    ...publicView(row),
    id: row.id,
    status: row.status,
    palette: row.palette,
    customHue: row.customHue,
    sharedAt: row.sharedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}
