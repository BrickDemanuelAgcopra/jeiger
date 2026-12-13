/* oxlint-disable no-await-in-loop -- guests answer one at a time, as people do. */
/**
 * A Meetup's email invitations, delivery statuses, reminders and blast
 * audiences against PostgreSQL (TASK-174 · `NOT-3`, `NOT-4`; PRD §12
 * q1277–q1281).
 *
 * Real: the migrations, `RsvpStore` (its lock), `MeetupGuestStore`,
 * `MeetupGuestService`, `MeetupInvitationService`, `MeetupReminders`,
 * `MeetupBroadcastAudience`, and `SuppressionService` over the real
 * `suppression_list`. Fakes: the event's facts, flags, config, the vaults
 * (reversible), the notification front door (captured; it can be made to
 * throw for one address), the daily quota and the queue. What it proves:
 *
 *  1. a preview stores nothing and names each line's problem, including the
 *     ones only the database knows (already invited, over the limit);
 *  2. an invite makes one guest per address with its own link — the token's
 *     SHA-256 is the pass, the token sealed — and each guest is Sent, or
 *     SendError when the enqueue threw; a resend fixes it;
 *  3. the daily quota refusing rolls the whole batch back; a draft sends
 *     nothing;
 *  4. the invitee answers with the link's pass, and their place in a queue is
 *     from their answer, not from the invitation; proving the same address by
 *     code reuses the same credential; a new link ends the old one;
 *  5. the hosts' list shows a bounced address as DeliveryError and an
 *     unsubscribed one as Unsubscribed — only while unanswered;
 *  6. reminders: Going at the going offset, the unanswered at theirs, each
 *     guest once, the emailed guest with their own link; nothing when the
 *     hosts turned reminders off, the flag is off, or the start moved;
 *  7. the blast audiences split accounts from emailed guests, with the bare
 *     link, and the unanswered guard counts what it should.
 */

import { createHash, randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { BroadcastSegments1789009800000 } from '../../src/migrations/1789009800000-BroadcastSegments.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { CreateEventWaitlistAndCheckIns1789007100000 } from '../../src/migrations/1789007100000-CreateEventWaitlistAndCheckIns.js';
import { CreateMeetupGuests1789012530000 } from '../../src/migrations/1789012530000-CreateMeetupGuests.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateOrganizerBroadcasts1789007700000 } from '../../src/migrations/1789007700000-CreateOrganizerBroadcasts.js';
import { CreateRsvpTables1789003000000 } from '../../src/migrations/1789003000000-CreateRsvpTables.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { MeetupInvitations1789012540000 } from '../../src/migrations/1789012540000-MeetupInvitations.js';
import { MeetupGuestUploads1789012550000 } from '../../src/migrations/1789012550000-MeetupGuestUploads.js';
import { MeetupGuestCheckIns1789012800000 } from '../../src/migrations/1789012800000-MeetupGuestCheckIns.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { SuppressionEntry } from '../../src/modules/notification/entities/suppression-entry.entity.js';
import { EmailSuppressions } from '../../src/modules/notification/email-suppressions.port.js';
import { SuppressionService } from '../../src/modules/notification/suppression.service.js';
import { MeetupBroadcastAudience } from '../../src/modules/rsvp/meetup/meetup-broadcast-audience.js';
import { MeetupGuestService } from '../../src/modules/rsvp/meetup/meetup-guest.service.js';
import { MeetupGuestStore } from '../../src/modules/rsvp/meetup/meetup-guest.store.js';
import { MeetupInvitationService } from '../../src/modules/rsvp/meetup/meetup-invitation.service.js';
import { MeetupReminders } from '../../src/modules/rsvp/meetup/meetup-reminders.service.js';
import { RsvpStore } from '../../src/modules/rsvp/rsvp.store.js';
import { xlsxOf } from '../support/zip-writer.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 8,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const HOUR = 3_600_000;
const WEB = 'https://jeiger.test';
const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

interface Trigger {
  readonly templateKey: string;
  readonly recipients: readonly { userId?: string; email?: string; displayName?: string }[];
  readonly variables: Record<string, string>;
  readonly idempotencyKey: string;
}

/** The `t` of an invitation's link. */
function tokenOf(trigger: Trigger | undefined): string {
  return (
    new URL(trigger?.variables['inviteUrl'] ?? 'https://x.invalid').searchParams.get('t') ?? ''
  );
}

function rows(...emails: string[]): { name: string; email: string }[] {
  return emails.map((email) => ({ name: email.split('@')[0] ?? email, email }));
}

describe('a Meetup’s invitations, delivery, reminders and blasts (NOT-3, NOT-4)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateEventDrafts1789001600000().up(runner);
      await new CreateEventTables1789002500000().up(runner);
      await new EventVisibility1789016900000().up(runner);
      await new EventThemeQuantity1789012860000().up(runner);
      await new EventThemeVariant1789018240000().up(runner);
      await new NetworkEvents1789009500000().up(runner);
      await new SuggestADate1789004600000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      await new CreateRsvpTables1789003000000().up(runner);
      await new CreateEventWaitlistAndCheckIns1789007100000().up(runner);
      await new CreateMeetupGuests1789012530000().up(runner);
      await new CreateOrganizerBroadcasts1789007700000().up(runner);
      await new BroadcastSegments1789009800000().up(runner);
      await new MeetupInvitations1789012540000().up(runner);
      await new MeetupGuestUploads1789012550000().up(runner);
      // TASK-223: the check-in columns the entity now selects.
      await new MeetupGuestCheckIns1789012800000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events CASCADE');
    await dataSource.query('TRUNCATE event_rsvp_settings CASCADE');
    await dataSource.query('TRUNCATE suppression_list');
  });

  async function world(options: { status?: 'published' | 'draft'; startsInHours?: number } = {}) {
    const organizer = randomUUID();
    const startsAt = new Date(Date.now() + (options.startsInHours ?? 240) * HOUR);
    const status = options.status ?? 'published';
    const [row] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                           timezone, currency, published_at)
       VALUES ('meetup', $3, $1, 'Supper', $2, 90, 'America/Toronto', 'CAD',
               CASE WHEN $3 = 'published' THEN now() END)
       RETURNING id`,
      [organizer, startsAt, status],
    );
    const eventId = row!.id;
    const facts = {
      eventId,
      type: 'meetup' as const,
      status,
      groupId: null,
      organizerUserId: organizer,
      title: 'Supper',
      startsAt,
      durationMin: 90,
      timezone: 'America/Toronto',
      cancelReason: null,
      isPaid: false,
      currency: 'CAD',
    };
    const events = {
      factsFor: vi.fn(async (id: string) => (id === eventId ? { ...facts } : undefined)),
      visibleTo: vi.fn(async (_viewer: string | null, id: string) =>
        id === eventId ? { ...facts } : undefined,
      ),
      roleOf: vi.fn(async (userId: string) => (userId === organizer ? 'editor' : 'none')),
    };
    const flags: Record<string, boolean> = {
      meetup_rsvp: true,
      meetup_guest_import: true,
      meetup_reminders: true,
      meetup_blasts: true,
    };
    const config: Record<string, unknown> = {
      'rsvp.plus_ones_max': 1,
      'rsvp.max_guests_per_rsvp': 5,
      'event.share_link_rsvp': true,
      'rsvp.guest_pass_days': 30,
      'rsvp.guest_retention_days': 30,
      'rsvp.max_capacity': 1000,
      'rsvp.answer_max_length': 500,
      'event.email_invites_max': 3,
      'event.guest_import_max_bytes': 524_288,
      'event.meetup_reminders': { unansweredMinutes: [10_080], goingMinutes: [120] },
      'broadcast.event_blasts_max': 10,
      'broadcast.event_blast_unanswered_max': 100,
      'notification.web_base_url': WEB,
    };
    const configStore = { get: async (key: string) => config[key] };
    const flagStore = { isOn: async (key: string) => flags[key] ?? false };
    const vault = {
      seal: (_field: string, value: string) => ({
        envelope: Buffer.from(value),
        index: value.trim().toLowerCase(),
      }),
      open: (_field: string, envelope: Buffer) => envelope.toString(),
    };
    const credentials = {
      seal: (_field: string, value: string) => Buffer.from(`sealed:${value}`),
      open: (_field: string, envelope: Buffer) => envelope.toString().replace(/^sealed:/u, ''),
    };
    const triggers: Trigger[] = [];
    const failFor = new Set<string>();
    const notifications = {
      trigger: vi.fn(async (input: Trigger) => {
        const email = input.recipients[0]?.email;
        if (email !== undefined && failFor.has(email)) throw new Error('redis down');
        triggers.push(input);
        return { notificationId: randomUUID(), enqueued: 1 };
      }),
    };
    const quota = { allowed: true, consumed: 0 };
    const queue: {
      name: string;
      data: unknown;
      options: { idempotencyKey: string; delay: number };
    }[] = [];
    const names = {
      displayNamesOf: async (ids: readonly string[]) =>
        new Map(ids.map((id) => [id, id === organizer ? 'Olive' : `Person ${id.slice(0, 4)}`])),
    };
    const audit = { record: vi.fn(async () => undefined) };
    const rsvps = new RsvpStore(dataSource);
    const guests = new MeetupGuestStore(dataSource);
    const suppression = new SuppressionService(dataSource.getRepository(SuppressionEntry));
    const participants = { meetupParticipants: async () => [] };

    const guestService = new MeetupGuestService(
      dataSource,
      rsvps,
      guests,
      events as never,
      participants as never,
      flagStore as never,
      configStore as never,
      { restrictedFor: async () => new Set(), formRules: async () => ({}) } as never,
      audit as never,
      vault as never,
      {
        start: async () => ({ kind: 'sent' as const, expiresInMinutes: 10 }),
        verify: async (input: { code: string }) => (input.code === '123456' ? 'ok' : 'wrong'),
      } as never,
      names as never,
      { can: async () => ({ allowed: true }) } as never,
      credentials as never,
      new EmailSuppressions(suppression),
    );
    const invitations = new MeetupInvitationService(
      dataSource,
      rsvps,
      guests,
      events as never,
      {
        consume: async (_userId: string, people: number) => {
          quota.consumed += people;
          return { allowed: quota.allowed, retryAfterSeconds: 60, limit: 200 };
        },
      },
      flagStore as never,
      configStore as never,
      audit as never,
      notifications as never,
      vault as never,
      credentials as never,
      names as never,
    );
    const reminders = new MeetupReminders(
      {
        add: async (_queue: string, name: string, data: unknown, jobOptions: never) => {
          queue.push({ name, data, options: jobOptions });
        },
      } as never,
      configStore as never,
      flagStore as never,
      events as never,
      rsvps,
      guests,
      notifications as never,
      vault as never,
      credentials as never,
    );
    const audience = new MeetupBroadcastAudience(
      events as never,
      participants as never,
      guests,
      flagStore as never,
      configStore as never,
      vault as never,
    );
    const invitationFor = (email: string): Trigger | undefined =>
      triggers.findLast(
        (t) => t.templateKey === 'events.meetup_invitation' && t.recipients[0]?.email === email,
      );
    return {
      eventId,
      organizer,
      facts,
      flags,
      config,
      triggers,
      failFor,
      quota,
      queue,
      guests,
      suppression,
      guestService,
      invitations,
      reminders,
      audience,
      invitationFor,
    };
  }

  it('previews typed lines and an XLSX without storing anything, naming each problem', async () => {
    const w = await world();
    await w.invitations.invite(w.organizer, w.eventId, rows('ana@example.com'));
    const typed = await w.invitations.preview(w.organizer, w.eventId, {
      kind: 'text',
      text: 'Ana <ana@example.com>\nnot-an-email\nben@example.com\ncara@example.com\ndee@example.com',
    });
    expect(typed.remaining).toBe(2);
    expect(typed.rows.map((row) => row.email)).toEqual(['ben@example.com', 'cara@example.com']);
    expect(typed.problems.map((problem) => [problem.line, problem.code])).toEqual([
      [1, 'already_invited'],
      [2, 'missing_email'],
      [5, 'over_limit'],
    ]);

    const sheet = await w.invitations.preview(w.organizer, w.eventId, {
      kind: 'file',
      buffer: xlsxOf([
        ['Email', 'Name'],
        ['eli@example.com', 'Eli'],
      ]),
    });
    expect(sheet.rows).toEqual([{ line: 2, name: 'Eli', email: 'eli@example.com' }]);
    // One guest from the first invite; the previews added nobody.
    expect((await w.guests.guestsOf(w.eventId)).length).toBe(1);
  });

  it('invites each address once with its own link, Sent or SendError, and a resend fixes it', async () => {
    const w = await world();
    w.failFor.add('ben@example.com');
    const result = await w.invitations.invite(
      w.organizer,
      w.eventId,
      rows('ana@example.com', 'ben@example.com', 'ANA@example.com'),
    );
    expect(result).toEqual({
      sent: 1,
      sendErrors: 1,
      problems: [expect.objectContaining({ line: 3, code: 'duplicate_in_file' })],
    });
    const stored = await w.guests.guestsOf(w.eventId);
    const ana = stored.find((row) => row.name === 'ana')!;
    const ben = stored.find((row) => row.name === 'ben')!;
    expect(ana).toMatchObject({ source: 'email', status: 'sent', invitedBy: w.organizer });
    expect(ana.lastSentAt).not.toBeNull();
    expect(ben.status).toBe('send_error');

    const invitation = w.invitationFor('ana@example.com');
    expect(invitation?.variables['inviteUrl']).toMatch(
      new RegExp(`^${WEB}/events/${w.eventId}/rsvp\\?t=[A-Za-z0-9_-]{43}$`, 'u'),
    );
    expect(invitation?.variables['hostName']).toBe('Olive');
    expect(invitation?.variables['startsAt']).toContain('(America/Toronto)');
    const token = tokenOf(invitation);
    // Only the hash matches; the token is kept sealed, never as itself.
    expect(ana.passHash).toBe(sha256(token));
    expect(ana.inviteTokenEncrypted?.toString()).toBe(`sealed:${token}`);
    expect(JSON.stringify(await dataSource.query('SELECT * FROM event_guests'))).not.toContain(
      `"${token}"`,
    );

    w.failFor.clear();
    expect(await w.invitations.resend(w.organizer, w.eventId, ben.id)).toEqual({ sent: true });
    expect((await w.guests.byId(w.eventId, ben.id))?.status).toBe('sent');
    // The same link again, not a new one.
    expect(tokenOf(w.invitationFor('ben@example.com'))).toBe(
      (await w.invitations.link(w.organizer, w.eventId, ben.id)).url.split('t=')[1],
    );
  });

  it('rolls the whole batch back when the daily quota refuses, and a draft sends nothing', async () => {
    const w = await world();
    w.quota.allowed = false;
    await expect(
      w.invitations.invite(w.organizer, w.eventId, rows('ana@example.com', 'ben@example.com')),
    ).rejects.toMatchObject({ reason: 'throttled' });
    expect(await w.guests.guestsOf(w.eventId)).toEqual([]);
    expect(w.triggers).toEqual([]);

    const draft = await world({ status: 'draft' });
    await expect(
      draft.invitations.invite(draft.organizer, draft.eventId, rows('ana@example.com')),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(await draft.guests.guestsOf(draft.eventId)).toEqual([]);
  });

  it('lets the invitee answer with their link, queues them from their answer, and keeps one credential', async () => {
    const w = await world();
    await w.invitations.invite(w.organizer, w.eventId, rows('ana@example.com', 'ben@example.com'));
    const anaToken = tokenOf(w.invitationFor('ana@example.com'));
    const before = Date.now();
    const going = await w.guestService.answerWithPass(
      anaToken,
      w.eventId,
      { answer: 'going', plusOnes: 0, plusOneNames: [], answers: [] },
      {},
    );
    expect(going.status).toBe('going');
    const ana = (await w.guests.guestsOf(w.eventId)).find((row) => row.name === 'ana')!;
    expect(ana.firstRsvpAt.getTime()).toBeGreaterThanOrEqual(before);

    // Proving the same address by code: the pass handed back is the link's token.
    const ben = (await w.guests.guestsOf(w.eventId)).find((row) => row.name === 'ben')!;
    const benToken = tokenOf(w.invitationFor('ben@example.com'));
    const proved = await w.guestService.verifyEmailCode(
      w.eventId,
      {
        email: 'ben@example.com',
        code: '123456',
        name: 'Ben',
        answer: { answer: 'maybe', plusOnes: 0, plusOneNames: [], answers: [] },
      },
      {},
    );
    expect(proved.pass).toBe(benToken);
    expect(proved.guest.guestId).toBe(ben.id);

    // A new link ends the old one.
    const fresh = await w.invitations.newLink(w.organizer, w.eventId, ben.id);
    const freshToken = new URL(fresh.url).searchParams.get('t')!;
    expect(freshToken).not.toBe(benToken);
    await expect(
      w.guestService.answerWithPass(
        benToken,
        w.eventId,
        { answer: 'going', plusOnes: 0, plusOneNames: [], answers: [] },
        {},
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
    expect(
      (
        await w.guestService.answerWithPass(
          freshToken,
          w.eventId,
          { answer: 'going', plusOnes: 0, plusOneNames: [], answers: [] },
          {},
        )
      ).status,
    ).toBe('going');
  });

  it('shows a bounce as DeliveryError and an unsubscribe as Unsubscribed, only while unanswered', async () => {
    const w = await world();
    await w.invitations.invite(
      w.organizer,
      w.eventId,
      rows('ana@example.com', 'ben@example.com', 'cara@example.com'),
    );
    await w.suppression.suppress({
      channel: 'email',
      address: 'ANA@example.com',
      reason: 'bounce',
    });
    await w.suppression.suppress({
      channel: 'email',
      address: 'ben@example.com',
      reason: 'unsubscribe',
    });
    await w.suppression.suppress({
      channel: 'email',
      address: 'cara@example.com',
      reason: 'bounce',
    });
    await w.guestService.answerWithPass(
      tokenOf(w.invitationFor('cara@example.com')),
      w.eventId,
      { answer: 'going', plusOnes: 0, plusOneNames: [], answers: [] },
      {},
    );
    const list = await w.guestService.hostList(w.organizer, w.eventId);
    const byName = new Map(list.items.map((item) => [item.name, item.status]));
    expect(byName.get('ana')).toBe('delivery_error');
    expect(byName.get('ben')).toBe('unsubscribed');
    expect(byName.get('cara')).toBe('going');
    expect(list.counts.unanswered).toBe(2);
    expect(list.items.find((item) => item.name === 'ana')?.lastSentAt).not.toBeNull();
  });

  it('reminds Going and the unanswered at their own offsets, each once, the emailed guest with their link', async () => {
    const w = await world();
    await w.invitations.invite(w.organizer, w.eventId, rows('ana@example.com', 'ben@example.com'));
    await w.guestService.answerWithPass(
      tokenOf(w.invitationFor('ana@example.com')),
      w.eventId,
      { answer: 'going', plusOnes: 0, plusOneNames: [], answers: [] },
      {},
    );
    const account = randomUUID();
    await w.guestService.answerAsUser(
      account,
      w.eventId,
      { answer: 'declined', plusOnes: 0, plusOneNames: [], answers: [] },
      {},
    );

    expect(await w.reminders.schedule(w.facts)).toBe(2);
    expect(w.queue.map((job) => (job.data as { audience: string }).audience).toSorted()).toEqual([
      'going',
      'unanswered',
    ]);
    const going = w.queue.find((job) => (job.data as { audience: string }).audience === 'going')!;
    expect(going.options.delay).toBeGreaterThan(200 * HOUR);

    const benToken = tokenOf(w.invitationFor('ben@example.com'));
    w.triggers.length = 0;
    const startsAt = w.facts.startsAt.toISOString();
    expect(
      await w.reminders.send({
        eventId: w.eventId,
        startsAt,
        offsetMinutes: 120,
        audience: 'going',
      }),
    ).toBe(1);
    expect(
      await w.reminders.send({
        eventId: w.eventId,
        startsAt,
        offsetMinutes: 10_080,
        audience: 'unanswered',
      }),
    ).toBe(1);
    const sent = w.triggers.filter((t) => t.templateKey === 'events.meetup_reminder');
    expect(sent.map((t) => t.recipients[0]?.email)).toEqual(['ana@example.com', 'ben@example.com']);
    expect(sent[1]?.variables['eventUrl']).toBe(`${WEB}/events/${w.eventId}/rsvp?t=${benToken}`);
    expect(new Set(sent.map((t) => t.idempotencyKey)).size).toBe(2);
    expect(sent[0]?.idempotencyKey).toContain(':120:');

    // The hosts turned them off; the flag went off; the start moved.
    await dataSource.query(
      `UPDATE event_rsvp_settings SET reminders_enabled = false WHERE event_id = $1`,
      [w.eventId],
    );
    expect(
      await w.reminders.send({
        eventId: w.eventId,
        startsAt,
        offsetMinutes: 120,
        audience: 'going',
      }),
    ).toBe(0);
    await dataSource.query(
      `UPDATE event_rsvp_settings SET reminders_enabled = true WHERE event_id = $1`,
      [w.eventId],
    );
    w.flags['meetup_reminders'] = false;
    expect(
      await w.reminders.send({
        eventId: w.eventId,
        startsAt,
        offsetMinutes: 120,
        audience: 'going',
      }),
    ).toBe(0);
    w.flags['meetup_reminders'] = true;
    expect(
      await w.reminders.send({
        eventId: w.eventId,
        startsAt: new Date(w.facts.startsAt.getTime() - HOUR).toISOString(),
        offsetMinutes: 120,
        audience: 'going',
      }),
    ).toBe(0);
  });

  it('pages the blast audiences — accounts and emailed guests apart, with the bare link — and counts the unanswered', async () => {
    const w = await world();
    await w.invitations.invite(w.organizer, w.eventId, rows('ana@example.com', 'ben@example.com'));
    const member = randomUUID();
    await w.guestService.answerAsUser(
      member,
      w.eventId,
      { answer: 'going', plusOnes: 0, plusOneNames: [], answers: [] },
      {},
    );
    await w.guestService.answerWithPass(
      tokenOf(w.invitationFor('ana@example.com')),
      w.eventId,
      { answer: 'going', plusOnes: 0, plusOneNames: [], answers: [] },
      {},
    );

    expect(await w.audience.applies(w.eventId)).toBe(true);
    expect(await w.audience.count(w.eventId, 'going')).toBe(2);
    const first = await w.audience.page(w.eventId, 'going', null, 1);
    const second = await w.audience.page(w.eventId, 'going', first.nextCursor, 1);
    expect(first.userIds).toEqual([member]);
    expect(second.contacts).toEqual([
      expect.objectContaining({
        email: 'ana@example.com',
        link: `${WEB}/events/${w.eventId}`,
      }),
    ]);
    const invited = await w.audience.page(w.eventId, 'invited', null, 10);
    expect(invited.contacts?.map((c) => c.email)).toEqual(['ben@example.com']);
    expect((await w.audience.rules(w.eventId)).unanswered).toEqual({ count: 1, max: 100 });

    w.flags['meetup_blasts'] = false;
    expect(await w.audience.applies(w.eventId)).toBe(false);
  });
});
