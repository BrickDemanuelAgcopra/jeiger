/**
 * Suggest a Date and Share Date against PostgreSQL (P69 · `DATE-6`).
 *
 * The rules that live in the database, and the acceptance lines end to end
 * over the real stores and the real `EventDateFactsProvider`:
 *
 * - **Suggest a Date**: `event_drafts` refuses a draft from nothing, a match
 *   on a Meetup draft and a match without its invitee; the open-draft index is
 *   `NULLS NOT DISTINCT`, so a second Suggest a Date is refused while a product
 *   draft beside it is not; `findOpen` finds a match-only draft; and
 *   **a non-matched invitee is denied while `date_event.require_match` is on**
 *   — the registry answers from real `matches` rows, and an unmatched pair is
 *   neither a counterpart nor a match.
 * - **Share Date**: the CHECKs and the one-live-link index; a link minted for a
 *   confirmed Date Event shows its venue, **shows the new venue after the
 *   event's venue changes**, and is **410 once revoked**; minting again revokes
 *   the old one; the manager's page; erasure takes the contacts with the links.
 */

import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateMatches1789004100000 } from '../../src/migrations/1789004100000-CreateMatches.js';
import { InstantMatchAtEvents1789007500000 } from '../../src/migrations/1789007500000-InstantMatchAtEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateDateShares1789004700000 } from '../../src/migrations/1789004700000-CreateDateShares.js';
import { CreateProfileTravel1789005100000 } from '../../src/migrations/1789005100000-CreateProfileTravel.js';
import { CreateMatchVerificationRequests1789005200000 } from '../../src/migrations/1789005200000-CreateMatchVerificationRequests.js';
import { CreateDatingVisibility1789005400000 } from '../../src/migrations/1789005400000-CreateDatingVisibility.js';
import { MatchRelationContributor } from '../../src/modules/dating/matches/match-contributors.js';
import { MatchStore } from '../../src/modules/dating/matches/match.store.js';
import { AdminShareDateController } from '../../src/modules/dating/share-date/admin-share-date.controller.js';
import { DateShareService } from '../../src/modules/dating/share-date/date-share.service.js';
import { DateShareStore } from '../../src/modules/dating/share-date/date-share.store.js';
import { EventDraftStore } from '../../src/modules/event/drafts/event-draft.store.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { DateEventMatchRegistry } from '../../src/modules/event/participants/date-event-match.registry.js';
import { EventDateFactsProvider } from '../../src/modules/event/share/event-date-facts.provider.js';
import { ViewerRelationRegistry } from '../../src/modules/profile/privacy/viewer-relation.registry.js';
import { fakeVault } from '../modules/event/support/event-fakes.js';
import { FakeScopedConfig } from '../modules/dating/support/swipe-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ALEX = 'aaaaaaaa-0000-4000-8000-000000000001';
const SAM = 'aaaaaaaa-0000-4000-8000-000000000002';
const KIT = 'aaaaaaaa-0000-4000-8000-000000000003';
const PRODUCT = 'cccccccc-0000-4000-8000-000000000001';
const CAFE = 'dddddddd-0000-4000-8000-000000000001';
const BAR = 'dddddddd-0000-4000-8000-000000000002';
const HOUR = 3_600_000;

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { code?: string }).code ?? '';
    }
    throw error;
  }
}

const tokenOf = (url: string) => new URL(url).searchParams.get('t') ?? '';
const actor = (userId: string) => ({ userId, entitlement: { userId } });

describe('Suggest a Date and Share Date over PostgreSQL', () => {
  let dataSource: DataSource;
  let events: EventStore;
  let drafts: EventDraftStore;
  let matches: MatchStore;
  let shares: DateShareStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateEventDrafts1789001600000().up(runner);
      await new CreateEventTables1789002500000().up(runner);
      await new EventVisibility1789016900000().up(runner);
      await new EventThemeQuantity1789012860000().up(runner);
      await new EventThemeVariant1789018240000().up(runner);
      // P100b: `events.network_id` / `network_group_ids`, which the entity maps.
      await new NetworkEvents1789009500000().up(runner);
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      await new CreateMatches1789004100000().up(runner);
      // P87c: `matches.origin` is NOT NULL with no default, and the erasure reads `event_dating_codes`.
      await new InstantMatchAtEvents1789007500000().up(runner);
      await new SuggestADate1789004600000().up(runner);
      await new CreateDateShares1789004700000().up(runner);
      // P70: the dating location reads `profile_travel`; the dating export reads the requests.
      await new CreateProfileTravel1789005100000().up(runner);
      await new CreateMatchVerificationRequests1789005200000().up(runner);
      // P71: Snooze and Incognito — the engine, the match timers and the export read it.
      await new CreateDatingVisibility1789005400000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events, event_drafts, matches, date_shares CASCADE');
    events = new EventStore(dataSource);
    drafts = new EventDraftStore(dataSource);
    matches = new MatchStore(dataSource);
    shares = new DateShareStore(dataSource);
  });

  const match = async (a: string, b: string, status = 'active'): Promise<string> => {
    const [first, second] = a < b ? [a, b] : [b, a];
    const rows = (await dataSource.query(
      // P87c: `origin` is NOT NULL with no default — every writer says where the pair came from.
      `INSERT INTO matches (user_a, user_b, status, expires_at, origin${status === 'unmatched' ? ', unmatched_by' : ''})
       VALUES ($1, $2, $3, $4, 'mutual_like'${status === 'unmatched' ? ', $1' : ''}) RETURNING id`,
      [first, second, status, new Date(Date.now() + 24 * HOUR)],
    )) as { id: string }[];
    return rows[0]?.id ?? '';
  };

  /* ------------------------------------------------------ Suggest a Date */

  describe('event_drafts from a match', () => {
    const draft = (values: Record<string, unknown>) =>
      dataSource.query(
        `INSERT INTO event_drafts (created_by, type, from_product_id, theme_product_ids, currency, match_id, invitee_user_id)
         VALUES ($1, $2, $3, $4::uuid[], 'EUR', $5, $6)`,
        [
          values['createdBy'] ?? ALEX,
          values['type'] ?? 'date',
          values['fromProductId'] ?? null,
          values['themes'] ?? '{}',
          values['matchId'] ?? null,
          values['inviteeUserId'] ?? null,
        ],
      );

    it('takes a match-only draft and refuses a draft from nothing', async () => {
      const matchId = await match(ALEX, SAM);
      expect(await sqlState(() => draft({ matchId, inviteeUserId: SAM }))).toBe('');
      expect(await sqlState(() => draft({}))).toBe('23514');
      // A product draft still needs its theme.
      expect(await sqlState(() => draft({ fromProductId: PRODUCT }))).toBe('23514');
    });

    it('refuses a match on a Meetup draft, and a match without the person it seeds', async () => {
      const matchId = await match(ALEX, SAM);
      expect(await sqlState(() => draft({ type: 'meetup', matchId, inviteeUserId: SAM }))).toBe(
        '23514',
      );
      expect(await sqlState(() => draft({ matchId }))).toBe('23514');
    });

    it('keeps one open Suggest a Date per match, apart from the product draft beside it', async () => {
      const matchId = await match(ALEX, SAM);
      await draft({ matchId, inviteeUserId: SAM });
      expect(await sqlState(() => draft({ matchId, inviteeUserId: SAM }))).toBe('23505');

      const themed = { fromProductId: PRODUCT, themes: `{${PRODUCT}}` };
      expect(await sqlState(() => draft(themed))).toBe('');
      expect(await sqlState(() => draft({ ...themed, matchId, inviteeUserId: SAM }))).toBe('');
      expect(await sqlState(() => draft(themed))).toBe('23505');

      const found = await drafts.findOpen(ALEX, { fromProductId: null, matchId }, 'date');
      expect(found).toMatchObject({ matchId, inviteeUserId: SAM, fromProductId: null });
      expect(
        await drafts.findOpen(ALEX, { fromProductId: PRODUCT, matchId: null }, 'date'),
      ).toMatchObject({ fromProductId: PRODUCT, matchId: null });
    });
  });

  describe('the match check over real rows', () => {
    function registry(requireMatch: boolean) {
      const config = new FakeScopedConfig().set('date_event.require_match', 'global', requireMatch);
      const dateEvents = new DateEventMatchRegistry(config as never);
      new MatchRelationContributor(
        new ViewerRelationRegistry(),
        dateEvents,
        matches,
      ).onModuleInit();
      return dateEvents;
    }

    it('names the other seat of an active match, and nobody for somebody else’s', async () => {
      const matchId = await match(ALEX, SAM);
      const dateEvents = registry(true);
      expect(await dateEvents.counterpartOf(ALEX, matchId)).toBe(SAM);
      expect(await dateEvents.counterpartOf(SAM, matchId)).toBe(ALEX);
      expect(await dateEvents.counterpartOf(KIT, matchId)).toBeNull();
    });

    it('denies a non-matched invitee while require_match is on (acceptance)', async () => {
      const unmatched = await match(ALEX, SAM, 'unmatched');
      const dateEvents = registry(true);
      expect(await dateEvents.counterpartOf(ALEX, unmatched)).toBeNull();
      expect(await dateEvents.decide({ organizerUserId: ALEX, inviteeUserId: SAM })).toEqual({
        allowed: false,
        reason: 'not_a_match',
      });
      expect(await dateEvents.decide({ organizerUserId: ALEX, inviteeUserId: KIT })).toEqual({
        allowed: false,
        reason: 'not_a_match',
      });
      expect(await registry(false).decide({ organizerUserId: ALEX, inviteeUserId: KIT })).toEqual({
        allowed: true,
      });
    });
  });

  /* ---------------------------------------------------------- Share Date */

  describe('date_shares', () => {
    const share = (values: Record<string, unknown>) =>
      dataSource.query(
        `INSERT INTO date_shares (event_id, created_by, token_hash, revoked_at) VALUES ($1, $2, $3, $4) RETURNING id`,
        [
          values['eventId'] ?? CAFE,
          values['createdBy'] ?? ALEX,
          values['tokenHash'] ?? 'a'.repeat(64),
          values['revokedAt'] ?? null,
        ],
      );

    it('stores a hash only, one live link per dater and event', async () => {
      expect(await sqlState(() => share({ tokenHash: 'not-a-hash' }))).toBe('23514');
      await share({});
      expect(await sqlState(() => share({ tokenHash: 'b'.repeat(64) }))).toBe('23505');
      expect(
        await sqlState(() => share({ tokenHash: 'c'.repeat(64), revokedAt: new Date() })),
      ).toBe('');
      expect(await sqlState(() => share({ tokenHash: 'a'.repeat(64), createdBy: SAM }))).toBe(
        '23505',
      );
    });

    it('holds a contact as an address or a number, never both or neither', async () => {
      const [row] = (await share({})) as { id: string }[];
      const contact = (email: Buffer | null, phone: Buffer | null) =>
        dataSource.query(
          `INSERT INTO date_share_contacts (share_id, name, email_encrypted, email_index, phone_encrypted, phone_index)
           VALUES ($1, 'Kim', $2, $3, $4, $5)`,
          [row?.id, email, email === null ? null : 'e', phone, phone === null ? null : 'p'],
        );
      expect(await sqlState(() => contact(Buffer.from('x'), null))).toBe('');
      expect(await sqlState(() => contact(null, null))).toBe('23514');
      expect(await sqlState(() => contact(Buffer.from('x'), Buffer.from('y')))).toBe('23514');
    });
  });

  describe('a Share Date link over the live event', () => {
    const places = new Map([
      [CAFE, { name: 'Café Luna', address: null }],
      [BAR, { name: 'Bar Nova', address: null }],
    ]);

    async function confirmedDate(): Promise<string> {
      const row = await dataSource.transaction(async (manager) =>
        events.insert(
          {
            type: 'date',
            status: 'published',
            state: 'Confirmed',
            publishedAt: new Date(),
            currency: 'EUR',
            organizerUserId: ALEX,
            createdBy: ALEX,
            title: 'Dinner',
            startsAt: new Date(Date.now() + 48 * HOUR),
            durationMin: 120,
            timezone: 'Europe/Berlin',
            venueBusinessId: CAFE,
          },
          manager,
        ),
      );
      await dataSource.transaction(async (manager) =>
        events.insertParticipant(
          {
            eventId: row.id,
            userId: SAM,
            name: 'Sam',
            emailEncrypted: null,
            emailIndex: null,
            phoneEncrypted: null,
            phoneIndex: null,
            createdBy: ALEX,
          },
          manager,
        ),
      );
      await dataSource.query(
        `UPDATE event_participants SET status = 'Accepted' WHERE event_id = $1`,
        [row.id],
      );
      return row.id;
    }

    function service() {
      const facts = new EventDateFactsProvider(events, {
        placeOf: async (id: string) => places.get(id),
      } as never);
      const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n' })) };
      return {
        notifications,
        service: new DateShareService(
          dataSource,
          shares,
          new FakeScopedConfig() as never,
          { isOn: async () => true } as never,
          notifications as never,
          facts,
          fakeVault() as never,
          { displayNamesOf: async () => new Map([[ALEX, 'Alex']]) } as never,
        ),
      };
    }

    it('shows the venue, reflects a venue change, and is 410 once revoked (acceptance)', async () => {
      const eventId = await confirmedDate();
      const { service: shareDates, notifications } = service();

      const created = await shareDates.create(actor(SAM), eventId, {
        contacts: [{ name: 'Kim', email: 'kim@example.com' }],
      });
      expect(notifications.trigger).toHaveBeenCalledOnce();
      const first = await shareDates.view(tokenOf(created.url));
      expect(first).toMatchObject({
        sharerName: 'Sam',
        matchName: 'Alex',
        venue: { name: 'Café Luna', address: null },
      });

      // The two daters change the venue; the link is not re-minted.
      await events.update(eventId, { venueBusinessId: BAR });
      expect((await shareDates.view(tokenOf(created.url))).venue?.name).toBe('Bar Nova');

      await shareDates.revoke(SAM, eventId);
      await expect(shareDates.view(tokenOf(created.url))).rejects.toMatchObject({
        reason: 'gone',
        details: { reason: 'share_revoked' },
      });
    });

    it('revokes the previous link when a dater mints another, under concurrency', async () => {
      const eventId = await confirmedDate();
      const { service: shareDates } = service();

      const results = await Promise.all(
        Array.from({ length: 5 }, () => shareDates.create(actor(ALEX), eventId, {})),
      );
      const counted = (await dataSource.query(
        `SELECT count(*)::int AS count FROM date_shares WHERE event_id = $1 AND revoked_at IS NULL`,
        [eventId],
      )) as { count: number }[];
      expect(counted[0]?.count).toBe(1);
      const live = await Promise.allSettled(
        results.map(async (result) => shareDates.view(tokenOf(result.url))),
      );
      expect(live.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    });

    it('pages the manager’s list newest first, then erases a sharer with their contacts', async () => {
      const eventId = await confirmedDate();
      const { service: shareDates } = service();
      await shareDates.create(actor(ALEX), eventId, {
        contacts: [
          { name: 'Kim', email: 'kim@example.com' },
          { name: 'Lee', phone: '+4915112345678' },
        ],
      });
      await shareDates.create(actor(SAM), eventId, {});
      await shareDates.create(actor(SAM), eventId, {});

      const admin = new AdminShareDateController(
        dataSource,
        shares,
        new FakeScopedConfig() as never,
        { record: vi.fn() } as never,
      );
      const first = await admin.list({ limit: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = await admin.list({ limit: 2, cursor: first.nextCursor ?? undefined });
      expect(second.items).toHaveLength(1);
      expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(3);
      expect(second.items[0]).toMatchObject({ createdBy: ALEX, contactCount: 2 });
      expect(await shares.counts()).toEqual({ active: 2, revoked: 1 });

      expect(await shares.eraseFor(ALEX)).toEqual({ shares: 1, contacts: 2 });
      const remaining = (await dataSource.query(
        `SELECT count(*)::int AS left FROM date_share_contacts`,
      )) as { left: number }[];
      expect(remaining[0]?.left).toBe(0);
    });
  });
});
