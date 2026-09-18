/**
 * Share Date (P69 · `DATE-6`; PDD §10; feature map §15; ADR-077).
 *
 * > "**Share Date** reads the confirmed event to populate a shareable,
 * > updatable link with an expiring token."
 *
 * ## The link is a key to a live page, not a snapshot
 *
 * Nothing about the date is copied into `date_shares`. Opening the link asks
 * `EVENT_DATE_FACTS` for the event as it is now, so a venue the two daters
 * change, a time the organizer moves or a cancellation is what the friend sees
 * next — "auto-updated on event changes" is a property of the read, not a job
 * that could lag. The expiry is computed the same way
 * (`share_date.expiry_hours_after_end` past the date's end), so a rescheduled
 * date moves it.
 *
 * ## Four rules
 *
 * 1. **Behind the `share_date` flag**, whose `countries` targeting is feature
 *    map §15's "geo flag". A flag that cannot be read is off.
 * 2. **Either dater of a confirmed Date Event may share it**
 *    (`shareDateEligibility`). Somebody who is not on the date gets a 404 —
 *    a stranger must not learn a date exists at an id — and a dater whose date
 *    is not ready gets a 409 naming why.
 * 3. **One live link per dater per event.** Minting again revokes the previous
 *    one in the same transaction, under an advisory lock, so a forgotten link
 *    cannot outlive the one its owner is looking at.
 * 4. **The link is shown once.** Only its hash is stored; the create answer is
 *    the one place the URL exists, and a trusted contact receives it once by
 *    email or SMS. A later change is told to the same contacts *without* a
 *    link (`dating.share_date_updated`), because they already have it.
 *
 * Refusals raised after a commit are not a concern here: nothing is settled
 * before a refusal (the P58 rule has nothing to protect).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import {
  formatShareAddress,
  isDater,
  SHARE_DATE_REFUSAL_MESSAGES,
  shareDateCounterpart,
  shareDateEligibility,
  shareDateExpiresAt,
  type DateShare,
  type DateShareCreated,
  type DateShareView,
  type DateShareWrite,
  type ShareDateFacts,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_DATE_FACTS,
  type EventDateFactsPort,
} from '../../event/share/event-date-facts.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { DatingRejectedError, surfaceOff } from '../dating-errors.js';
import { flagContextOf, type DatingActor } from '../dating.types.js';
import type { DateShareContactRow, DateShareRow } from './date-share.entity.js';
import { DateShareStore, type NewDateShareContact } from './date-share.store.js';
import {
  buildShareDateUrl,
  hashShareToken,
  isShareToken,
  mintShareToken,
} from './date-share-token.js';

/** PostgreSQL's unique-violation code. */
const UNIQUE_VIOLATION = '23505';

/** A contact opened for sending — never returned by a route. */
export interface OpenedContact {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
  readonly phone: string | null;
}

@Injectable()
export class DateShareService {
  private readonly logger = new Logger(DateShareService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: DateShareStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly notifications: NotificationsService,
    @Inject(EVENT_DATE_FACTS) private readonly events: EventDateFactsPort,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /* ---------------------------------------------------------------- owner */

  /** Mint a link to a confirmed Date Event, revoking this dater's previous one. */
  async create(
    actor: DatingActor,
    eventId: string,
    input: DateShareWrite,
  ): Promise<DateShareCreated> {
    if (!(await this.flagOn(actor))) throw surfaceOff();

    const facts = await this.eligibleFacts(actor.userId, eventId);
    const contacts = input.contacts ?? [];
    const maxContacts = await this.config.get('share_date.max_contacts', {});
    if (contacts.length > maxContacts) {
      throw new DatingRejectedError(
        'invalid',
        `A date can be shared with at most ${maxContacts} contacts.`,
        {
          fieldErrors: [
            {
              field: 'contacts',
              code: 'too_many_contacts',
              message: `At most ${maxContacts} contacts.`,
            },
          ],
          max: maxContacts,
        },
      );
    }

    const sealed: NewDateShareContact[] = contacts.map((contact) => {
      const email =
        contact.email === undefined
          ? null
          : this.vault.seal('date_share_contacts.email', contact.email);
      const phone =
        contact.phone === undefined
          ? null
          : this.vault.seal('date_share_contacts.phone', contact.phone);
      return {
        name: contact.name,
        emailEncrypted: email?.envelope ?? null,
        emailIndex: email?.index ?? null,
        phoneEncrypted: phone?.envelope ?? null,
        phoneIndex: phone?.index ?? null,
      };
    });
    const indexes = sealed.map((contact) => contact.emailIndex ?? contact.phoneIndex);
    if (new Set(indexes).size !== indexes.length) throw duplicateContact();

    const minted = mintShareToken();
    let written: { share: DateShareRow; contacts: DateShareContactRow[] };
    try {
      written = await this.dataSource.transaction(async (manager) => {
        await this.store.lockOwner(eventId, actor.userId, manager);
        await this.store.revokeLive(eventId, actor.userId, manager);
        return this.store.insert(
          { eventId, createdBy: actor.userId, tokenHash: minted.hash },
          sealed,
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw duplicateContact();
      throw error;
    }

    // After commit: the URL exists only in this answer and these messages.
    const url = buildShareDateUrl(
      await this.config.get('notification.web_base_url', {}),
      minted.token,
    );
    const hours = await this.config.get('share_date.expiry_hours_after_end', {});
    const expiresAt = shareDateExpiresAt(facts.startsAt, facts.durationMin, hours);
    const sharerName = (await this.displayNames([actor.userId])).get(actor.userId) ?? null;
    await Promise.all(
      written.contacts.map(async (contact) =>
        this.send(
          'dating.share_date',
          this.open(contact),
          {
            sharerName: sharerName ?? 'Someone',
            shareUrl: url,
            expiresAt: expiresAt?.toISOString() ?? '',
          },
          `share-date:${written.share.id}:${contact.id}`,
        ),
      ),
    );

    return {
      share: this.present(written.share, written.contacts, expiresAt),
      url,
    };
  }

  /** This dater's live share on an event, without its link. */
  async mine(userId: string, eventId: string): Promise<DateShare> {
    const share = await this.store.findLive(eventId, userId);
    if (share === undefined) throw noShare();
    const [facts, contacts, hours] = await Promise.all([
      this.events.factsFor(eventId),
      this.store.contactsOf([share.id]),
      this.config.get('share_date.expiry_hours_after_end', {}),
    ]);
    if (facts === undefined || !isDater(facts, userId)) throw noShare();
    return this.present(
      share,
      contacts,
      shareDateExpiresAt(facts.startsAt, facts.durationMin, hours),
    );
  }

  /**
   * Revoke this dater's live link. Idempotent — revoking nothing is not an
   * error, because the state the caller asked for is the state they are in.
   * Not behind the flag: turning a feature off must never stop somebody
   * taking back a link to where they will be.
   */
  async revoke(userId: string, eventId: string): Promise<void> {
    await this.store.revokeLive(eventId, userId);
  }

  /* --------------------------------------------------------------- public */

  /**
   * What the link shows. Forged or unknown → 404 `share_not_found`; revoked →
   * 410 `share_revoked`; past its expiry → 410 `share_expired`. The event is
   * read now, so the page is the date as it is.
   */
  async view(token: string, now: Date = new Date()): Promise<DateShareView> {
    if (!isShareToken(token)) throw linkNotFound();
    const share = await this.store.findByTokenHash(hashShareToken(token));
    if (share === undefined) throw linkNotFound();
    if (share.revokedAt !== null) {
      throw new DatingRejectedError('gone', 'This link has been turned off.', {
        reason: 'share_revoked',
      });
    }

    const facts = await this.events.factsFor(share.eventId);
    if (facts === undefined || !isDater(facts, share.createdBy) || facts.startsAt === null) {
      throw linkNotFound();
    }
    const hours = await this.config.get('share_date.expiry_hours_after_end', {});
    const expiresAt = shareDateExpiresAt(facts.startsAt, facts.durationMin, hours);
    if (expiresAt === null || expiresAt.getTime() <= now.getTime()) {
      throw new DatingRejectedError('gone', 'This link has expired.', { reason: 'share_expired' });
    }

    const counterpart = shareDateCounterpart(facts, share.createdBy);
    const names = await this.displayNames(
      counterpart === null ? [share.createdBy] : [share.createdBy, counterpart],
    );

    try {
      await this.store.recordView(share.id);
    } catch (error) {
      this.logger.warn(`could not count a Share Date view: ${messageOf(error)}`);
    }

    return {
      status:
        facts.status === 'cancelled' || facts.state === 'Cancelled' ? 'cancelled' : 'confirmed',
      title: facts.title,
      sharerName: names.get(share.createdBy) ?? participantName(facts, share.createdBy),
      matchName:
        counterpart === null
          ? null
          : (names.get(counterpart) ?? participantName(facts, counterpart)),
      startsAt: facts.startsAt.toISOString(),
      durationMin: facts.durationMin,
      timezone: facts.timezone,
      online: facts.online,
      venue:
        facts.venue === null
          ? null
          : { name: facts.venue.name, address: formatShareAddress(facts.venue.address) },
      address: facts.address,
      updatedAt: facts.updatedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
  }

  /* ------------------------------------------------------------- listener */

  /**
   * Tell every live share's contacts that the date changed (the listener's
   * work). A share already past its expiry tells nobody; one failed message
   * never stops the next.
   */
  async notifyChange(
    eventId: string,
    changeText: string,
    idempotencyPrefix: string,
    now: Date = new Date(),
  ): Promise<number> {
    const shares = await this.store.liveForEvent(eventId);
    if (shares.length === 0) return 0;
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) return 0;

    const hours = await this.config.get('share_date.expiry_hours_after_end', {});
    const expiresAt = shareDateExpiresAt(facts.startsAt, facts.durationMin, hours);
    if (expiresAt !== null && expiresAt.getTime() <= now.getTime()) return 0;

    const contacts = await this.store.contactsOf(shares.map((share) => share.id));
    if (contacts.length === 0) return 0;
    const owners = new Map(shares.map((share) => [share.id, share.createdBy]));
    const names = await this.displayNames([...new Set(owners.values())]);

    let sent = 0;
    for (const contact of contacts) {
      const owner = owners.get(contact.shareId);
      // oxlint-disable-next-line no-await-in-loop -- each contact on its own, so one failure is one
      const ok = await this.send(
        'dating.share_date_updated',
        this.open(contact),
        {
          sharerName: (owner === undefined ? undefined : names.get(owner)) ?? 'Someone',
          changeText,
        },
        `${idempotencyPrefix}:${contact.id}`,
      );
      if (ok) sent += 1;
    }
    return sent;
  }

  /* -------------------------------------------------------------- private */

  private async eligibleFacts(userId: string, eventId: string): Promise<ShareDateFacts> {
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) throw new DatingRejectedError('not_found', 'No such date.');
    const decision = shareDateEligibility(facts, userId);
    if (!decision.allowed) {
      // A stranger learns nothing about the event; a dater learns what is missing.
      if (decision.reason === 'not_a_dater' || decision.reason === 'not_a_date') {
        throw new DatingRejectedError('not_found', 'No such date.');
      }
      throw new DatingRejectedError('conflict', SHARE_DATE_REFUSAL_MESSAGES[decision.reason], {
        reason: decision.reason,
      });
    }
    return facts;
  }

  private async flagOn(actor: DatingActor): Promise<boolean> {
    try {
      return await this.flags.isOn('share_date', flagContextOf(actor));
    } catch {
      // Every flag failure resolves off (CLAUDE.md, flags).
      return false;
    }
  }

  private open(contact: DateShareContactRow): OpenedContact {
    return {
      id: contact.id,
      name: contact.name,
      email:
        contact.emailEncrypted === null
          ? null
          : this.vault.open('date_share_contacts.email', contact.emailEncrypted),
      phone:
        contact.phoneEncrypted === null
          ? null
          : this.vault.open('date_share_contacts.phone', contact.phoneEncrypted),
    };
  }

  /** One trigger per contact, each on its own; a failure is logged, never thrown. */
  private async send(
    templateKey: 'dating.share_date' | 'dating.share_date_updated',
    contact: OpenedContact,
    variables: Record<string, string>,
    idempotencyKey: string,
  ): Promise<boolean> {
    try {
      await this.notifications.trigger({
        templateKey,
        recipients: [
          contact.email === null ? { phone: contact.phone ?? undefined } : { email: contact.email },
        ],
        variables,
        idempotencyKey,
      });
      return true;
    } catch (error) {
      this.logger.error(`could not send ${templateKey} (${idempotencyKey}): ${messageOf(error)}`);
      return false;
    }
  }

  private async displayNames(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    try {
      return await this.names.displayNamesOf(userIds);
    } catch (error) {
      this.logger.warn(`could not read display names: ${messageOf(error)}`);
      return new Map();
    }
  }

  private present(
    share: DateShareRow,
    contacts: readonly DateShareContactRow[],
    expiresAt: Date | null,
  ): DateShare {
    return {
      id: share.id,
      eventId: share.eventId,
      createdAt: share.createdAt.toISOString(),
      expiresAt: expiresAt?.toISOString() ?? null,
      contacts: contacts.map((contact) => ({
        id: contact.id,
        name: contact.name,
        channel: contact.emailEncrypted === null ? 'sms' : 'email',
      })),
      viewCount: share.viewCount,
      lastViewedAt: share.lastViewedAt?.toISOString() ?? null,
    };
  }
}

function participantName(facts: ShareDateFacts, userId: string): string | null {
  return facts.participants.find((participant) => participant.userId === userId)?.name ?? null;
}

const noShare = (): DatingRejectedError =>
  new DatingRejectedError('not_found', 'You have not shared this date.');

const linkNotFound = (): DatingRejectedError =>
  new DatingRejectedError('not_found', 'This link does not work.', { reason: 'share_not_found' });

const duplicateContact = (): DatingRejectedError =>
  new DatingRejectedError('invalid', 'The same contact is listed twice.', {
    fieldErrors: [
      {
        field: 'contacts',
        code: 'duplicate_contact',
        message: 'The same contact is listed twice.',
      },
    ],
  });

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string }).code === UNIQUE_VIOLATION
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
