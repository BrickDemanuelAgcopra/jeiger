/**
 * The Invitation Style against PostgreSQL (TASK-172 · `EVT-15`; PRD §12
 * q1261, q1272).
 *
 * The real migration (its CHECKs and its six seeded templates), the real
 * store, `EventAccess` and `InvitationStyleService`; the edges — flags, the
 * plan resolver, the media read, the audit sink — are stand-ins. What it
 * proves:
 *
 *  1. the library: six occasions seeded, narrowed by occasion and by mood;
 *  2. a template saves and resolves to its artwork and computed colours; a
 *     custom hue resolves to its own colours, AA by construction;
 *  3. a custom poster or hue needs `event.invitation_style.custom`, a
 *     template does not;
 *  4. an uploaded poster is drawn only when it is this event's, approved and
 *     public — somebody else's id draws the template's art instead;
 *  5. the database refuses a preset **and** a hue, neither, and a hue of 360;
 *  6. only an editor saves; a viewer reads; the flag closes it.
 */

import { randomUUID } from 'node:crypto';

import { contrastRatio } from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateEventCohosts1789012500000 } from '../../src/migrations/1789012500000-CreateEventCohosts.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { CreateInvitationStyles1789012510000 } from '../../src/migrations/1789012510000-CreateInvitationStyles.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { EventAccess } from '../../src/modules/event/access/event-access.service.js';
import { EventCohostStore } from '../../src/modules/event/cohosts/event-cohost.store.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { NetworkEventRules } from '../../src/modules/event/network/network-event-rules.js';
import { InvitationStyleService } from '../../src/modules/event/style/invitation-style.service.js';
import { InvitationStyleStore } from '../../src/modules/event/style/invitation-style.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ENTITLEMENT = {} as never;

/** A `MediaView` as `MEDIA_CARDS` answers one: approved, public. */
function posterView(id: string, ownerId: string) {
  const link = (name: string, side: number) => ({
    name,
    key: `media/${id}/${name}.webp`,
    contentType: 'image/webp',
    bytes: 1000,
    width: side,
    height: side,
    url: `https://cdn.example.test/${id}/${name}.webp`,
  });
  return {
    id,
    ownerType: 'event',
    ownerId,
    kind: 'image',
    status: 'approved',
    sensitive: false,
    variants: { medium: link('medium', 640), animated: link('animated', 640) },
  };
}

describe('the Invitation Style (EVT-15)', () => {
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
      await new CreateEventCohosts1789012500000().up(runner);
      await new CreateInvitationStyles1789012510000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events CASCADE');
  });

  function world() {
    const flag = { on: true };
    const custom = { allowed: true };
    const media = new Map<string, unknown>();
    const eventStore = new EventStore(dataSource);
    const rbac = { can: vi.fn(async () => false) };
    const groups = {
      contextFor: vi.fn(async () => undefined),
      contextsFor: vi.fn(async () => new Map()),
      activeMemberIds: vi.fn(async () => []),
      isActiveMember: vi.fn(async () => false),
    };
    const networks = new NetworkEventRules(
      rbac as never,
      {
        contextFor: async () => undefined,
        contextsFor: async () => new Map(),
        activeGroupIds: async () => [],
      } as never,
      groups as never,
    );
    const flags = { isOn: vi.fn(async () => flag.on) };
    const access = new EventAccess(
      eventStore,
      rbac as never,
      groups as never,
      networks,
      new EventCohostStore(dataSource),
      flags as never,
    );
    const audit = { record: vi.fn(async (_entry: { action: string }, _m?: unknown) => undefined) };
    const resolver = { can: vi.fn(async () => ({ allowed: custom.allowed, reason: 'plan' })) };
    const cards = {
      cardsFor: vi.fn(async (ids: readonly string[]) => {
        const out = new Map<string, unknown>();
        for (const id of ids) if (media.has(id)) out.set(id, media.get(id));
        return out;
      }),
    };
    const service = new InvitationStyleService(
      dataSource,
      access,
      new InvitationStyleStore(dataSource),
      flags as never,
      resolver as never,
      audit as never,
      cards as never,
    );
    return { flag, custom, media, service, audit };
  }

  async function seedMeetup(organizer: string, status: 'draft' | 'published' = 'published') {
    const [event] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                           timezone, currency, published_at)
       VALUES ('meetup', $2, $1, 'Supper', now() + interval '4 days', 90, 'Europe/Berlin', 'EUR',
               CASE WHEN $2 = 'published' THEN now() END)
       RETURNING id`,
      [organizer, status],
    );
    return event!.id;
  }

  async function templateFor(occasion: string): Promise<string> {
    const [row] = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM invitation_style_templates WHERE occasion = $1`,
      [occasion],
    );
    return row!.id;
  }

  const style = {
    templateId: null,
    posterMediaId: null,
    palette: null,
    customHue: null,
    font: 'classic',
    effect: 'none',
  } as const;

  it('seeds six occasions and narrows them by occasion and by mood', async () => {
    const w = world();
    const all = await w.service.templates({});
    expect(all.items.map((item) => item.occasion).toSorted()).toEqual(
      ['birthday', 'dinner', 'game_night', 'happy_hour', 'picnic', 'product_launch'].toSorted(),
    );
    expect((await w.service.templates({ occasion: 'picnic' })).items).toHaveLength(1);
    const cozy = await w.service.templates({ mood: 'cozy' });
    expect(cozy.items.map((item) => item.occasion).toSorted()).toEqual(['dinner', 'picnic']);
    w.flag.on = false;
    expect(await w.service.templates({})).toEqual({ items: [] });
  });

  it('saves a template and resolves its art and computed colours; a viewer reads it', async () => {
    const w = world();
    const organizer = randomUUID();
    const eventId = await seedMeetup(organizer);
    const templateId = await templateFor('birthday');
    const saved = await w.service.save({ userId: organizer, entitlement: ENTITLEMENT }, eventId, {
      ...style,
      templateId,
      palette: 'blush',
      font: 'friendly',
      effect: 'confetti',
    });
    expect(saved).toMatchObject({
      templateId,
      poster: { kind: 'art', art: 'balloons' },
      background: '#fbcfe8',
      font: 'friendly',
      effect: 'confetti',
    });
    expect(contrastRatio(saved.background, saved.foreground)).toBeGreaterThanOrEqual(4.5);
    expect(w.audit.record.mock.calls.map(([entry]) => entry.action)).toEqual(['event.style.set']);

    const stranger = await w.service.view(null, eventId, undefined);
    expect(stranger).toMatchObject({ open: true, custom: false, style: { background: '#fbcfe8' } });
  });

  it('asks the plan for a custom hue or poster, and not for a template', async () => {
    const w = world();
    const organizer = randomUUID();
    const eventId = await seedMeetup(organizer);
    w.custom.allowed = false;
    const actor = { userId: organizer, entitlement: ENTITLEMENT };
    await expect(
      w.service.save(actor, eventId, { ...style, customHue: 200 }),
    ).rejects.toMatchObject({ reason: 'capability' });
    await expect(
      w.service.save(actor, eventId, { ...style, palette: 'ocean', posterMediaId: randomUUID() }),
    ).rejects.toMatchObject({ reason: 'capability' });
    await expect(
      w.service.save(actor, eventId, { ...style, palette: 'ocean' }),
    ).resolves.toMatchObject({ palette: 'ocean' });

    w.custom.allowed = true;
    const hue = await w.service.save(actor, eventId, { ...style, customHue: 200 });
    expect(hue).toMatchObject({ palette: null, customHue: 200 });
    expect(contrastRatio(hue.background, hue.foreground)).toBeGreaterThanOrEqual(4.5);
  });

  it('draws an uploaded poster only when it is this event’s', async () => {
    const w = world();
    const organizer = randomUUID();
    const eventId = await seedMeetup(organizer);
    const otherEvent = await seedMeetup(randomUUID());
    const mine = randomUUID();
    const theirs = randomUUID();
    w.media.set(mine, posterView(mine, eventId));
    w.media.set(theirs, posterView(theirs, otherEvent));
    const actor = { userId: organizer, entitlement: ENTITLEMENT };
    const templateId = await templateFor('dinner');

    const own = await w.service.save(actor, eventId, {
      ...style,
      templateId,
      palette: 'midnight',
      posterMediaId: mine,
    });
    expect(own.poster).toEqual({
      kind: 'media',
      mediaId: mine,
      url: `https://cdn.example.test/${mine}/medium.webp`,
      animatedUrl: `https://cdn.example.test/${mine}/animated.webp`,
    });

    const borrowed = await w.service.save(actor, eventId, {
      ...style,
      templateId,
      palette: 'midnight',
      posterMediaId: theirs,
    });
    expect(borrowed.poster).toEqual({ kind: 'art', art: 'candles' });

    // Not approved yet (MEDIA_CARDS answers nothing): the template's art, until it is.
    const pending = randomUUID();
    const later = await w.service.save(actor, eventId, {
      ...style,
      palette: 'midnight',
      posterMediaId: pending,
    });
    expect(later.poster).toEqual({ kind: 'none' });
    w.media.set(pending, posterView(pending, eventId));
    expect((await w.service.view(null, eventId, undefined)).style?.poster).toMatchObject({
      kind: 'media',
      mediaId: pending,
    });
  });

  it('lets only an editor save, and closes with the flag', async () => {
    const w = world();
    const organizer = randomUUID();
    const eventId = await seedMeetup(organizer);
    await expect(
      w.service.save({ userId: randomUUID(), entitlement: ENTITLEMENT }, eventId, {
        ...style,
        palette: 'ember',
      }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    w.flag.on = false;
    expect(await w.service.view(organizer, eventId, ENTITLEMENT)).toEqual({
      open: false,
      custom: false,
      style: null,
    });
    await expect(
      w.service.save({ userId: organizer, entitlement: ENTITLEMENT }, eventId, {
        ...style,
        palette: 'ember',
      }),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('refuses a preset and a hue, neither, a hue of 360 and an unknown font', async () => {
    const eventId = await seedMeetup(randomUUID());
    const insert = async (palette: string | null, hue: number | null, font = 'classic') =>
      dataSource.query(
        `INSERT INTO event_invitation_styles (event_id, palette, custom_hue, font, effect)
         VALUES ($1, $2, $3, $4, 'none')`,
        [eventId, palette, hue, font],
      );
    await expect(insert('ember', 10)).rejects.toThrow(/event_invitation_styles_colour_check/u);
    await expect(insert(null, null)).rejects.toThrow(/event_invitation_styles_colour_check/u);
    await expect(insert(null, 360)).rejects.toThrow(/event_invitation_styles_hue_check/u);
    await expect(insert('ember', null, 'comic')).rejects.toThrow(
      /event_invitation_styles_font_check/u,
    );
    await expect(insert('ember', null)).resolves.toBeDefined();
  });
});
