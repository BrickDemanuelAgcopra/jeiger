/**
 * A party's date poll — TASK-260 (`EVT-24`, PRD §12 q1486, after Partiful's
 * "Poll your guests").
 *
 * The host (an editor) offers two to five dates; the event's start becomes the
 * first, provisionally. The people invited — participants and guests on the
 * list, signed in — say which they can make. The host picks one: it becomes
 * the start (through `EventService.update`, so every rule of an edit holds)
 * and the poll closes. New options clear the votes.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { DatePollPick, DatePollView, DatePollVote, DatePollWrite } from '@jeiger/contracts';

import { EventAccess } from '../access/event-access.service.js';
import { EventGuestListRegistry } from '../access/event-guest-list.registry.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import { EventStore } from '../event.store.js';
import { EventService, type EventActor } from '../lifecycle/event.service.js';

interface PollRow {
  options: (Date | string)[];
  picked: number | null;
}

@Injectable()
export class EventDatePollService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: EventAccess,
    private readonly store: EventStore,
    private readonly lifecycle: EventService,
    private readonly guestList: EventGuestListRegistry,
  ) {}

  /** The poll as this viewer sees it, or `null` when the event has none. */
  async read(viewerId: string, eventId: string): Promise<DatePollView | null> {
    const event = await this.access.loadVisible(viewerId, eventId);
    return this.viewOf(viewerId, event);
  }

  async set(actor: EventActor, eventId: string, write: DatePollWrite): Promise<DatePollView> {
    const event = await this.access.loadEditable(actor.userId, eventId);
    if (event.type !== 'meetup') {
      throw new EventRejectedError(
        'invalid',
        'Only a Meetup, a party or a game takes a date poll.',
      );
    }
    const options = [...write.options].map((value) => new Date(value));
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO event_date_polls (event_id, options, picked, created_by)
         VALUES ($1, $2::timestamptz[], NULL, $3)
         ON CONFLICT (event_id) DO UPDATE
           SET options = EXCLUDED.options, picked = NULL, updated_at = now()`,
        [eventId, options, actor.userId],
      );
      // New dates are a new question: the old answers no longer fit it.
      await manager.query(`DELETE FROM event_date_poll_votes WHERE event_id = $1`, [eventId]);
    });
    const [first] = options;
    if (first !== undefined)
      await this.lifecycle.update(actor, eventId, { startsAt: first.toISOString() });
    return this.mustView(actor.userId, await this.access.load(eventId));
  }

  async vote(userId: string, eventId: string, vote: DatePollVote): Promise<DatePollView> {
    const event = await this.access.loadVisible(userId, eventId);
    const poll = await this.pollOf(eventId);
    if (poll === null || poll.picked !== null) {
      throw new EventRejectedError('invalid', 'This date poll is closed.');
    }
    if (!(await this.invited(userId, event)))
      throw new EventRejectedError('not_found', 'No such event.');
    const chosen = [...new Set(vote.options)].filter((index) => index < poll.options.length);
    await this.dataSource.query(
      `INSERT INTO event_date_poll_votes (event_id, voter_key, options)
       VALUES ($1, $2, $3::integer[])
       ON CONFLICT (event_id, voter_key) DO UPDATE
         SET options = EXCLUDED.options, updated_at = now()`,
      [eventId, `u:${userId}`, chosen],
    );
    return this.mustView(userId, event);
  }

  async pick(actor: EventActor, eventId: string, pick: DatePollPick): Promise<DatePollView> {
    await this.access.loadEditable(actor.userId, eventId);
    const poll = await this.pollOf(eventId);
    const chosen = poll?.options[pick.option];
    if (poll === null || chosen === undefined) {
      throw new EventRejectedError('invalid', 'Pick one of the dates offered.');
    }
    await this.lifecycle.update(actor, eventId, { startsAt: new Date(chosen).toISOString() });
    await this.dataSource.query(
      `UPDATE event_date_polls SET picked = $2, updated_at = now() WHERE event_id = $1`,
      [eventId, pick.option],
    );
    return this.mustView(actor.userId, await this.access.load(eventId));
  }

  private async pollOf(eventId: string): Promise<PollRow | null> {
    const rows: PollRow[] = await this.dataSource.query(
      `SELECT options, picked FROM event_date_polls WHERE event_id = $1`,
      [eventId],
    );
    return rows[0] ?? null;
  }

  private async mustView(viewerId: string, event: EventRow): Promise<DatePollView> {
    const view = await this.viewOf(viewerId, event);
    if (view === null) throw new EventRejectedError('not_found', 'No such date poll.');
    return view;
  }

  private async viewOf(viewerId: string, event: EventRow): Promise<DatePollView | null> {
    const poll = await this.pollOf(event.id);
    if (poll === null) return null;
    const votes: { voter_key: string; options: number[] }[] = await this.dataSource.query(
      `SELECT voter_key, options FROM event_date_poll_votes WHERE event_id = $1`,
      [event.id],
    );
    const mine = votes.find((vote) => vote.voter_key === `u:${viewerId}`)?.options ?? [];
    const open = poll.picked === null;
    const editor = await this.access.canEdit(viewerId, event);
    return {
      eventId: event.id,
      options: poll.options.map((startsAt, index) => ({
        startsAt: new Date(startsAt).toISOString(),
        votes: votes.filter((vote) => vote.options.includes(index)).length,
        mine: mine.includes(index),
      })),
      picked: poll.picked,
      mayVote: open && (await this.invited(viewerId, event)),
      mayPick: open && editor,
    };
  }

  /** An editor, a participant with an account, or a guest on the list. */
  private async invited(userId: string, event: EventRow): Promise<boolean> {
    if (await this.access.canEdit(userId, event)) return true;
    const participants = await this.store.participantsFor(event.id);
    if (participants.some((participant) => participant.userId === userId)) return true;
    return this.guestList.includes(event.id, { kind: 'user', userId });
  }
}
