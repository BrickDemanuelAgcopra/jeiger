/**
 * An event's registration answers as a CSV — feature map §27 row 3's
 * "export/consent permissions" (P100d · `NET-1`; ADR-139; PRD §12 q927).
 *
 * **This is the only export that carries an answer.** The broadcast audience
 * export (P88a), the network member export (P100c) and the attendee list's
 * `full`/`limited` details never did and still do not; the organizer's own
 * list shows answers on screen, which is not a file.
 *
 * ## Who
 *
 * `rsvp.answers_export.roles` names which of the event's roles may download it
 * (`EVENT_RSVPS.roleOf`: `editor`, `host`); shipped as the editor alone. Anybody
 * with no role gets the 404 every other RSVP route gives; a role the policy
 * leaves out gets `export_not_permitted` (403 — they know their own role).
 *
 * ## What
 *
 * One row per Going or Maybe RSVP: account id, display name, status, guests,
 * when they answered, then one column per question in the form's order. A
 * question declaring a **sensitive** category is left off the file — column and
 * all — unless `rsvp.answers_export.includeSensitive` is on. Every cell is made
 * inert for a spreadsheet (`toCsv`). The download is audited with its counts,
 * never its contents.
 */

import { Inject, Injectable } from '@nestjs/common';
import { answerCell, LISTED_RSVP_STATUSES, toCsv, type FormField } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { RsvpRejectedError, rsvpNotFound } from '../rsvp-errors.js';
import { RsvpStore } from '../rsvp.store.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { MeetupGuestStore } from '../meetup/meetup-guest.store.js';

export const ANSWERS_EXPORT_AUDIT_ACTION = 'rsvp.answers.export';

export interface AnswersExportFile {
  readonly filename: string;
  readonly csv: string;
}

const FIXED_COLUMNS = ['user_id', 'display_name', 'status', 'guests', 'responded_at'] as const;

@Injectable()
export class AnswersExportService {
  constructor(
    private readonly store: RsvpStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    // TASK-173 · `RSVP-9`: a Meetup's guests answer the same questions.
    private readonly meetupGuests: MeetupGuestStore,
  ) {}

  async export(actor: RsvpActor, eventId: string): Promise<AnswersExportFile> {
    const role = await this.events.roleOf(actor.userId, eventId);
    if (role === 'none') throw rsvpNotFound();
    const policy = await this.config.get('rsvp.answers_export', configContextOf(actor));
    if (!policy.roles.includes(role)) {
      throw new RsvpRejectedError(
        'export_not_permitted',
        'Your role on this event may not download its answers.',
        { role },
      );
    }
    const settings = await this.store.settingsFor(eventId);
    if (settings === undefined) {
      throw new RsvpRejectedError('not_found', 'This event has not opened RSVPs.');
    }

    const fields = settings.questions.filter(
      (field) => policy.includeSensitive || field.sensitive === undefined,
    );
    const facts = await this.events.factsFor(eventId);
    if (facts?.type === 'meetup') {
      return this.exportMeetup(actor, eventId, role, fields, settings.questions.length);
    }
    const rows = await this.store.listed(eventId, LISTED_RSVP_STATUSES);
    const names = await this.names.displayNamesOf(rows.map((row) => row.userId));
    const csv = toCsv(
      [...FIXED_COLUMNS, ...fields.map((field) => `${field.label} [${field.id}]`)],
      rows.map((row) => {
        const answers = new Map(row.answers.map((answer) => [answer.questionId, answer.value]));
        return [
          row.userId,
          names.get(row.userId) ?? null,
          row.status,
          row.guests,
          row.respondedAt.toISOString(),
          ...fields.map((field) => answerCell(answers.get(field.id))),
        ];
      }),
    );

    await this.audit.record({
      actorId: actor.userId,
      action: ANSWERS_EXPORT_AUDIT_ACTION,
      entityType: 'event',
      entityId: eventId,
      before: null,
      after: {
        rows: rows.length,
        questions: fields.length,
        sensitiveLeftOut: settings.questions.length - fields.length,
        role,
      },
    });
    return { filename: `event-${eventId}-answers.csv`, csv };
  }

  /**
   * TASK-173 · `RSVP-9`: a Meetup's guests — share-link visitors and signed-in
   * people — with the same columns after their own fixed ones. Never an
   * address: the guest gave it to prove who they are, not to be exported.
   */
  private async exportMeetup(
    actor: RsvpActor,
    eventId: string,
    role: string,
    fields: readonly FormField[],
    questionCount: number,
  ): Promise<AnswersExportFile> {
    const rows = (await this.meetupGuests.guestsOf(eventId)).filter((row) =>
      MEETUP_EXPORTED_STATUSES.has(row.status),
    );
    const csv = toCsv(
      [...MEETUP_FIXED_COLUMNS, ...fields.map((field) => `${field.label} [${field.id}]`)],
      rows.map((row) => {
        const answers = new Map(row.answers.map((answer) => [answer.questionId, answer.value]));
        return [
          row.id,
          row.name,
          row.status,
          row.plusOnes,
          row.plusOneNames.join('; '),
          row.firstRsvpAt.toISOString(),
          ...fields.map((field) => answerCell(answers.get(field.id))),
        ];
      }),
    );
    await this.audit.record({
      actorId: actor.userId,
      action: ANSWERS_EXPORT_AUDIT_ACTION,
      entityType: 'event',
      entityId: eventId,
      before: null,
      after: {
        rows: rows.length,
        questions: fields.length,
        sensitiveLeftOut: questionCount - fields.length,
        role,
        meetup: true,
      },
    });
    return { filename: `event-${eventId}-answers.csv`, csv };
  }
}

/** A Meetup guest's fixed columns. */
const MEETUP_FIXED_COLUMNS = [
  'guest_id',
  'name',
  'status',
  'plus_ones',
  'plus_one_names',
  'first_rsvp_at',
] as const;

/** The guests whose answers the hosts collected: coming, maybe, or waiting. */
const MEETUP_EXPORTED_STATUSES: ReadonlySet<string> = new Set([
  'going',
  'approved',
  'maybe',
  'pending_approval',
  'waitlist',
]);
