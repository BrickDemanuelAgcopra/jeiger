/* oxlint-disable no-await-in-loop -- migrations run in order, and fixtures are written one at a time. */
/**
 * Platform campaigns against PostgreSQL (P90d · TASK-090d; PRD §12 q731).
 *
 * Every migration is applied (the P89a pattern), because this reads three
 * modules' tables in one flow: consent in `notification_preferences`, homes in
 * `profiles`, the tree in `locations`. What only a real database can say:
 *
 * - the widened category CHECKs admit `marketing` and still refuse the unknown;
 * - consent paging returns opted-in accounts with a chosen channel on, in keyset order;
 * - `PLACE_RESIDENTS` walks each home up the tree, so a neighbourhood's
 *   resident is a city's and a country's, and nobody else's;
 * - a page is recorded once (the CTE), and "finished ⇔ completed_at" holds;
 * - the dispatcher's preference read refuses marketing until the account opts in.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { MarketingCampaignService } from '../../src/modules/notification/campaigns/campaign.service.js';
import { CampaignStore } from '../../src/modules/notification/campaigns/campaign.store.js';
import { NotificationPreferenceRow } from '../../src/modules/notification/entities/notification-preference.entity.js';
import { PreferencesService } from '../../src/modules/notification/preferences.service.js';
import { PlaceResidentsService } from '../../src/modules/profile/discovery/place-residents.service.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const NOW = new Date('2026-09-26T12:00:00.000Z');
const OPERATOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function account(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

/** A set's members, sorted, for a stable assertion. */
function ids(set: ReadonlySet<string>): string[] {
  return [...set].toSorted();
}

describe('platform campaigns against PostgreSQL', () => {
  let dataSource: DataSource;
  let store: CampaignStore;
  let residents: PlaceResidentsService;
  const places: Record<string, string> = {};

  async function place(key: string, kind: string, parent: string | null, code: string | null) {
    const rows: { id: string }[] = await dataSource.query(
      `INSERT INTO locations (kind, parent_id, name, slug, code) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kind, parent === null ? null : places[parent], key, `p90d-${key}`, code],
    );
    places[key] = rows[0]?.id ?? '';
  }

  async function person(n: number, home: string | null): Promise<void> {
    await dataSource.query(
      `INSERT INTO users (id, status, email_index, email_encrypted) VALUES ($1, 'active', $2, '\\x00'::bytea)`,
      [account(n), account(n).replaceAll('-', '').padEnd(64, '0')],
    );
    await dataSource.query(
      `INSERT INTO profiles (user_id, display_name, home_location_id) VALUES ($1, $2, $3)`,
      [account(n), `Person ${String(n)}`, home === null ? null : places[home]],
    );
  }

  async function consent(
    n: number,
    optIn: boolean,
    channels: Partial<Record<string, boolean>> = {},
  ) {
    await dataSource.query(
      `INSERT INTO notification_preferences (user_id, category, email, sms, push, inbox, marketing_opt_in)
       VALUES ($1, 'marketing', $2, true, $3, $4, $5)`,
      [
        account(n),
        channels['email'] ?? true,
        channels['push'] ?? true,
        channels['inbox'] ?? true,
        optIn,
      ],
    );
  }

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      for (const migration of await allMigrations()) await migration.up(runner);
    } finally {
      await runner.release();
    }
    store = new CampaignStore(dataSource);
    residents = new PlaceResidentsService(dataSource);

    await place('gb', 'country', null, 'GB');
    await place('england', 'state', 'gb', null);
    await place('leeds', 'city', 'england', null);
    await place('headingley', 'neighborhood', 'leeds', null);
    await place('york', 'city', 'england', null);
    await place('ie', 'country', null, 'IE');
    await place('dublin', 'city', 'ie', null);

    await person(1, 'headingley'); // in Leeds, through a neighbourhood
    await person(2, 'leeds');
    await person(3, 'york');
    await person(4, 'dublin');
    await person(5, null); // no home
    await person(6, 'leeds'); // never opted in
    await person(7, 'leeds'); // opted in, every channel off
    await consent(1, true);
    await consent(2, true, { email: false });
    await consent(3, true);
    await consent(4, true);
    await consent(5, true);
    await consent(6, false);
    await consent(7, true, { email: false, push: false, inbox: false });
  }, 300_000);

  afterAll(async () => {
    await dataSource.destroy();
  });

  it('admits the marketing family in both widened CHECKs, and nothing unknown', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO inbox_items (user_id, template_key, category, title, body, notification_id)
         VALUES ($1, 'marketing.campaign', 'marketing', 't', 'b', gen_random_uuid())`,
        [account(1)],
      ),
    ).resolves.toBeDefined();
    await expect(
      dataSource.query(
        `INSERT INTO notification_preferences (user_id, category) VALUES ($1, 'promotions')`,
        [account(1)],
      ),
    ).rejects.toThrow(/notification_preferences_category_check/u);
  });

  it('pages the opted-in accounts with a chosen channel on, in keyset order', async () => {
    expect(await store.optedInPage(['email', 'push', 'inbox'], null, 10)).toEqual([
      account(1),
      account(2),
      account(3),
      account(4),
      account(5),
    ]);
    // Email only: 2 switched email off.
    expect(await store.optedInPage(['email'], null, 10)).toEqual([
      account(1),
      account(3),
      account(4),
      account(5),
    ]);
    expect(await store.optedInPage(['email', 'push', 'inbox'], account(2), 2)).toEqual([
      account(3),
      account(4),
    ]);
  });

  it('finds a place’s residents among the ids it is given, and only those', async () => {
    const everyone = [1, 2, 3, 4, 5, 6, 7].map((n) => account(n));
    expect(ids(await residents.among(places['leeds'] ?? '', everyone))).toEqual([
      account(1),
      account(2),
      account(6),
      account(7),
    ]);
    expect(ids(await residents.among(places['gb'] ?? '', everyone))).toEqual([
      account(1),
      account(2),
      account(3),
      account(6),
      account(7),
    ]);
    expect(ids(await residents.among(places['ie'] ?? '', everyone))).toEqual([account(4)]);
    // A filter, never a list: asked about nobody, it names nobody.
    expect(ids(await residents.among(places['gb'] ?? '', []))).toEqual([]);
    expect(ids(await residents.among(places['gb'] ?? '', [account(4)]))).toEqual([]);
  });

  it('records a page once, and finishes with a completion instant', async () => {
    const campaign = await store.transaction(async (manager) =>
      store.insert(
        {
          title: 'Spring',
          body: 'Forty new places.',
          channels: ['email', 'push'],
          placeKind: 'city',
          placeLocationId: places['leeds'] ?? '',
          placeCountry: 'GB',
          placeName: 'Leeds',
          consentingAtSend: 2,
          sentBy: OPERATOR,
        },
        NOW,
        manager,
      ),
    );
    const first = await store.transaction(async (manager) =>
      store.recordPage(campaign.id, 0, 2, NOW, manager),
    );
    const again = await store.transaction(async (manager) =>
      store.recordPage(campaign.id, 0, 2, NOW, manager),
    );
    expect([first, again]).toEqual([true, false]);
    expect(await store.findById(campaign.id)).toMatchObject({
      status: 'sending',
      addressed: 2,
      pageCount: 1,
    });

    await store.complete(campaign.id, 'sent', NOW);
    expect(await store.findById(campaign.id)).toMatchObject({ status: 'sent', completedAt: NOW });
    // Finished is exactly "has a completion instant".
    await expect(
      dataSource.query(`UPDATE marketing_campaigns SET completed_at = NULL WHERE id = $1`, [
        campaign.id,
      ]),
    ).rejects.toThrow(/marketing_campaigns_completed_check/u);

    const since = await store.transaction(async (manager) =>
      store.placeSentSince(places['leeds'] ?? '', new Date(NOW.getTime() - 3_600_000), manager),
    );
    expect(since).toHaveLength(1);

    // Erasure detaches the operator and keeps the campaign.
    const detached = await store.transaction(async (manager) =>
      store.detachSender(OPERATOR, manager),
    );
    expect(detached).toBe(1);
    expect(await store.findById(campaign.id)).toMatchObject({ sentBy: null });
  });

  it('lets one send through a place’s window when five overlap', async () => {
    // A store that pauses between reading the window and inserting, so every
    // send has read "nothing sent yet" before any has written — without the
    // place lock, all five would pass (mutation-checked).
    let waiting = 0;
    // Not `Promise.withResolvers`: that is ES2024, and the workspace's lib is ES2023.
    const release: { all?: () => void } = {};
    const allRead = {
      promise: new Promise<void>((resolve) => {
        release.all = resolve;
      }),
      resolve: () => {
        release.all?.();
      },
    };
    class PausingStore extends CampaignStore {
      override async placeSentSince(
        ...args: Parameters<CampaignStore['placeSentSince']>
      ): Promise<Date[]> {
        const sent = await super.placeSentSince(...args);
        waiting += 1;
        if (waiting === 5) allRead.resolve();
        await Promise.race([allRead.promise, new Promise((resolve) => setTimeout(resolve, 1_500))]);
        return sent;
      }
    }
    const york = places['york'] ?? '';
    const service = new MarketingCampaignService(
      new PausingStore(dataSource),
      {
        get: async (key: string) =>
          key === 'marketing.campaign_limit' ? { max: 1, windowHours: 24 } : 200,
      } as never,
      { isOn: async () => true } as never,
      {
        get: async () => ({ id: york, kind: 'city', name: 'York', code: null }),
        ancestors: async () => [{ id: places['gb'] ?? '', kind: 'country', code: 'GB' }],
      } as never,
      { record: async () => undefined } as never,
      { add: async () => undefined } as never,
      { trigger: async () => ({ notificationId: 'n', enqueued: 0 }) } as never,
      residents,
      { verifiedContactsOf: async () => new Map() },
    );
    const request = {
      title: 'York',
      body: 'Overlapping sends.',
      channels: ['push'],
      audience: { kind: 'city', locationId: york },
    };
    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, async () => service.send(OPERATOR, request, NOW)),
    );
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const rows: { count: number }[] = await dataSource.query(
      `SELECT count(*)::int AS count FROM marketing_campaigns WHERE place_location_id = $1`,
      [york],
    );
    expect(rows[0]?.count).toBe(1);
  });

  it('refuses marketing at dispatch until the account opts in', async () => {
    const preferences = new PreferencesService(dataSource.getRepository(NotificationPreferenceRow));
    expect(await preferences.allows(account(6), 'marketing', 'email', false)).toBe('opted_out');
    expect(await preferences.allows(account(1), 'marketing', 'email', false)).toBe('allowed');
    // Nobody saved anything for an account never asked: default off.
    expect(await preferences.allows(OPERATOR, 'marketing', 'push', false)).toBe('opted_out');
    // Unsubscribing from a channel withdraws marketing consent.
    await preferences.optOutOfChannel(account(1), 'email');
    expect(await preferences.allows(account(1), 'marketing', 'push', false)).toBe('opted_out');
  });
});
