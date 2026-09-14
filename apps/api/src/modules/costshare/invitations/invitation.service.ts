/**
 * The invitation form, reached by link or in-app (`CS-5`; PDD §8.4, §15;
 * ADR-054).
 *
 * > "Invitation is a **form** with Approve / Reject / **Counter-propose** (new
 * > %, date, venue), reachable via secure expiring link or in-app"
 *
 * ## Who is answering
 *
 * - **By link** the token says who: it is hashed, the hash is looked up on
 *   *this* event, and the participant it names must be the `participantId` the
 *   body is bound to. A token that fails any of those is a **404**, the same
 *   answer as an event that does not exist, so a guesser learns nothing.
 * - **In-app** the session says who: the account's own participant row on the
 *   event. No token is asked for, and an event that has not been sent has no
 *   invitation to show (404).
 *
 * Both end in `NegotiationService.respond`, which re-reads everything that
 * decides the answer under the event row lock. The early checks here (spent,
 * expired) only let the **GET** refuse the same way the POST would.
 *
 * ## What a counter-proposal may say
 *
 * Checked here, before the lock, as PDD §8.3's structured field errors, because
 * each check reads another module or a config row: at least one field
 * (`empty_proposal`); a percentage only under a scheme that takes cost input
 * (`unexpected_input` under the RPS Challenge) and only one of
 * `costshare.pct_steps` (`not_in_steps`); a time in the future
 * (`not_in_future`); a venue that `VenueService` says can be booked
 * (`venue_unavailable`). What the organizer then does with it is P47's.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  INVITATION_ACTIONS,
  InvitationTokenSchema,
  isTerminalEventState,
  schemeHidesCostInputs,
  type ConfigContext,
  type CostShareFieldError,
  type InvitationAnswer,
  type InvitationAnswerResult,
  type InvitationCounter,
  type InvitationForm,
  type InvitationLinkAnswer,
  type InvitationView,
} from '@jeiger/contracts';

import { VenueService } from '../../business/venue/venue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type NegotiationParticipant,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import { CostShareRejectedError } from '../costshare-errors.js';
import { CostShareStore } from '../cost-share.store.js';
import {
  invitationExpired,
  NegotiationService,
  type ParticipantAnswer,
} from '../negotiation/negotiation.service.js';
import { InvitationContentService } from './invitation-content.service.js';
import { hashInvitationToken } from './invitation-token.js';

interface Located {
  readonly event: NegotiationSnapshot;
  readonly participant: NegotiationParticipant;
}

@Injectable()
export class InvitationService {
  constructor(
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly negotiation: NegotiationService,
    private readonly content: InvitationContentService,
    private readonly store: CostShareStore,
    private readonly config: ConfigStore,
    private readonly venues: VenueService,
  ) {}

  /*
   * --------------------------------------------------------------- by link
   */

  async viewByToken(
    eventId: string,
    token: string,
    context: ConfigContext,
  ): Promise<InvitationView> {
    const located = await this.locateByToken(eventId, token);
    if (located.participant.inviteTokenUsedAt !== null) throw used();
    if (invitationExpired(located.event, new Date())) throw expired(located.event);
    return this.present(located, context);
  }

  async respondByToken(
    eventId: string,
    body: InvitationLinkAnswer,
    context: ConfigContext,
  ): Promise<InvitationAnswerResult> {
    const located = await this.locateByToken(eventId, body.token);
    if (located.participant.id !== body.participantId) throw notFound();
    return this.answer(located, body, context, hashInvitationToken(body.token));
  }

  /*
   * ----------------------------------------------------------------- in-app
   */

  async viewForUser(
    eventId: string,
    userId: string,
    context: ConfigContext,
  ): Promise<InvitationView> {
    return this.present(await this.locateForUser(eventId, userId), context);
  }

  async respondForUser(
    eventId: string,
    userId: string,
    body: InvitationAnswer,
    context: ConfigContext,
  ): Promise<InvitationAnswerResult> {
    return this.answer(await this.locateForUser(eventId, userId), body, context);
  }

  /*
   * --------------------------------------------------------------- internal
   */

  private async locateByToken(eventId: string, token: string): Promise<Located> {
    // A malformed token cannot have been minted; refuse it before hashing.
    if (!InvitationTokenSchema.safeParse(token).success) throw notFound();
    const participantId = await this.events.participantByInviteToken(
      eventId,
      hashInvitationToken(token),
    );
    if (participantId === undefined) throw notFound();
    return this.locate(eventId, participantId);
  }

  private async locateForUser(eventId: string, userId: string): Promise<Located> {
    const participantId = await this.events.participantOfUser(eventId, userId);
    if (participantId === undefined) throw notFound();
    const located = await this.locate(eventId, participantId);
    if (located.event.state === 'Draft') throw notFound();
    return located;
  }

  private async locate(eventId: string, participantId: string): Promise<Located> {
    const event = await this.events.snapshot(eventId);
    const participant = event?.participants.find((candidate) => candidate.id === participantId);
    if (event === undefined || participant === undefined) throw notFound();
    return { event, participant };
  }

  private async answer(
    located: Located,
    body: InvitationAnswer,
    context: ConfigContext,
    tokenHash?: string,
  ): Promise<InvitationAnswerResult> {
    // The same refusals `respond` makes under the lock, made first here so a
    // spent or expired link is not answered with a counter-proposal's 400.
    if (tokenHash !== undefined && located.participant.inviteTokenUsedAt !== null) throw used();
    if (invitationExpired(located.event, new Date())) throw expired(located.event);
    const answer: ParticipantAnswer =
      body.action === 'counter'
        ? await this.checkCounter(located.event, body, context)
        : { action: body.action };
    const outcome = await this.negotiation.respond(
      located.participant.id,
      answer,
      tokenHash === undefined ? {} : { tokenHash },
    );
    return {
      eventId: outcome.eventId,
      participantId: outcome.participantId,
      participantStatus: outcome.status,
      state: outcome.state,
      roundId: outcome.roundId,
    };
  }

  private async checkCounter(
    event: NegotiationSnapshot,
    counter: InvitationCounter,
    context: ConfigContext,
  ): Promise<ParticipantAnswer> {
    const errors: CostShareFieldError[] = [];
    if (
      counter.pct === undefined &&
      counter.startsAt === undefined &&
      counter.venueId === undefined
    ) {
      errors.push({
        field: 'counter',
        code: 'empty_proposal',
        message: 'Propose a share, a time or a venue.',
      });
    }

    if (counter.pct !== undefined) {
      const terms = await this.store.termsFor(event.eventId);
      if (terms !== undefined && schemeHidesCostInputs(terms.schemeCode)) {
        errors.push({
          field: 'pct',
          code: 'unexpected_input',
          message: 'Under the RPS Challenge the game decides who pays.',
        });
      } else {
        const steps = await this.config.get('costshare.pct_steps', context);
        if (!steps.includes(counter.pct)) {
          errors.push({
            field: 'pct',
            code: 'not_in_steps',
            message: `Choose one of ${steps.join(', ')}.`,
          });
        }
      }
    }

    const startsAt = counter.startsAt === undefined ? null : new Date(counter.startsAt);
    if (startsAt !== null && startsAt.getTime() <= Date.now()) {
      errors.push({
        field: 'startsAt',
        code: 'not_in_future',
        message: 'Propose a time that has not passed.',
      });
    }

    if (counter.venueId !== undefined) {
      const venue = await this.venues.bookingProfile(counter.venueId);
      if (venue === undefined || !venue.bookable) {
        errors.push({
          field: 'venueId',
          code: 'venue_unavailable',
          message: 'That place cannot host an event.',
        });
      }
    }

    if (errors.length > 0) {
      throw new CostShareRejectedError('invalid', errors[0]?.message ?? 'Invalid proposal.', {
        errors,
      });
    }
    return {
      action: 'counter',
      pct: counter.pct ?? null,
      startsAt,
      venueId: counter.venueId ?? null,
    };
  }

  private async present(located: Located, context: ConfigContext): Promise<InvitationView> {
    const { event, participant } = located;
    const [content, table, steps, rounds] = await Promise.all([
      this.content.gather(event),
      this.negotiation.viewForParticipant(event.eventId),
      this.config.get('costshare.pct_steps', context),
      this.store.roundCount(participant.id),
    ]);
    return {
      eventId: event.eventId,
      eventType: table.eventType,
      state: event.state,
      participantId: participant.id,
      participantStatus: participant.status,
      title: content.facts.title,
      description: content.facts.description,
      startsAt: content.facts.startsAt?.toISOString() ?? null,
      durationMin: content.facts.durationMin,
      timezone: content.facts.timezone,
      organizerName: content.organizerName,
      venue: content.venue,
      products: [...content.products],
      scheme: table.scheme,
      estimate: table.estimate,
      rows: table.rows,
      expiresAt: event.inviteExpiresAt?.toISOString() ?? null,
      form: formFor(event, participant, table.scheme, steps, rounds),
    };
  }
}

/** Which actions and counter fields the form offers right now. */
export function formFor(
  event: NegotiationSnapshot,
  participant: NegotiationParticipant,
  scheme: InvitationView['scheme'],
  steps: readonly number[],
  roundsUsed: number,
  now: Date = new Date(),
): InvitationForm {
  const answerable =
    participant.status === 'Invited' &&
    event.state !== 'Draft' &&
    !isTerminalEventState(event.state) &&
    !invitationExpired(event, now);
  const roundsLeft = roundsUsed < Math.max(1, event.maxRounds ?? 1);
  return {
    actions: answerable
      ? INVITATION_ACTIONS.filter((action) => action !== 'counter' || roundsLeft)
      : [],
    counter: {
      pctSteps: scheme !== null && schemeHidesCostInputs(scheme) ? null : [...steps],
      startsAt: true,
      venueId: true,
    },
  };
}

function notFound(): CostShareRejectedError {
  return new CostShareRejectedError('not_found', 'No such invitation.');
}

function used(): CostShareRejectedError {
  return new CostShareRejectedError(
    'invitation_used',
    'This invitation link has already been used.',
  );
}

function expired(event: NegotiationSnapshot): CostShareRejectedError {
  return new CostShareRejectedError('invitation_expired', 'This invitation has expired.', {
    expiresAt: event.inviteExpiresAt?.toISOString() ?? null,
  });
}
