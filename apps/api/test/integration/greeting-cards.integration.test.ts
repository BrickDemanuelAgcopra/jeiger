/**
 * Greeting cards against PostgreSQL (TASK-176 · `EVT-17`; PRD §12 q1285).
 *
 * Real: the migration and `GreetingCardService` over the real table, and the
 * data-rights contributor. Fakes: flags, config, `can()` and the policy scan
 * (which finds what each test says). What it proves:
 *
 *  1. a draft is its owner's alone; the per-account limit holds;
 *  2. sharing is refused on a prohibited term and nothing is minted; a clean
 *     card gets a link whose token is never stored, only its SHA-256;
 *  3. the link shows the card to anybody, with the colours resolved and
 *     nothing of the owner but the name they wrote; withdrawing ends it, and a
 *     new share mints a different link;
 *  4. an edit of a shared card is screened again;
 *  5. the table refuses a shared card without a hash and a colour that is
 *     both or neither;
 *  6. erasure removes the account's cards and their links.
 */

import { createHash, randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateGreetingCards1789012560000 } from '../../src/migrations/1789012560000-CreateGreetingCards.js';
import { GreetingCardDataRightsContributor } from '../../src/modules/content/greeting-cards/greeting-card-data-rights.contributor.js';
import { GreetingCardRow } from '../../src/modules/content/greeting-cards/greeting-card.entity.js';
import {
  GreetingCardRejectedError,
  GreetingCardService,
} from '../../src/modules/content/greeting-cards/greeting-card.service.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 4,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const card = {
  art: 'balloons' as const,
  palette: 'sunset' as const,
  customHue: null,
  font: 'friendly' as const,
  effect: 'confetti' as const,
  message: 'Happy birthday, Ana!',
  toName: 'Ana',
  fromName: 'Ben',
};

function tokenOf(url: string): string {
  return new URL(url).searchParams.get('t') ?? '';
}

async function refusal(promise: Promise<unknown>): Promise<GreetingCardRejectedError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GreetingCardRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('greeting cards (EVT-17)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource({ ...dataSourceOptionsFrom(env), entities: [GreetingCardRow] });
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateGreetingCards1789012560000().up(runner);
    } finally {
      await runner.release();
    }
  }, 120_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE greeting_cards');
  });

  function world(options: { banned?: string; max?: number } = {}) {
    const scan = vi.fn(async (subject: { fields: Record<string, string | null> }) => ({
      findings:
        options.banned !== undefined &&
        Object.values(subject.fields).some(
          (value) => value?.includes(options.banned ?? '') === true,
        )
          ? [{ kind: 'prohibited_term', field: 'message', excerpt: '', confidence: 1 }]
          : [],
      score: 0,
    }));
    const config: Record<string, unknown> = {
      'greeting_card.max_per_user': options.max ?? 100,
      'greeting_card.message_max_length': 600,
      'notification.web_base_url': 'https://jeiger.test',
    };
    const service = new GreetingCardService(
      dataSource.getRepository(GreetingCardRow),
      { get: async (key: string) => config[key] } as never,
      { isOn: async () => true } as never,
      { can: async () => ({ allowed: true }) } as never,
      { scan } as never,
    );
    return { service, scan };
  }

  it('keeps a draft its owner’s, and holds the per-account limit', async () => {
    const { service } = world({ max: 1 });
    const owner = randomUUID();
    const draft = await service.create(owner, card);
    expect(draft.status).toBe('draft');
    const listed = await service.list({ userId: owner, entitlement: {} as never });
    expect(listed.items).toHaveLength(1);
    expect(listed.messageMax).toBe(600);
    expect((await refusal(service.get(randomUUID(), draft.id))).reason).toBe('not_found');
    expect((await refusal(service.create(owner, card))).reason).toBe('limit');
  });

  it('refuses to share a prohibited term, mints nothing, and shares a clean card by hash only', async () => {
    const { service } = world({ banned: 'zzbanned' });
    const owner = randomUUID();
    const bad = await service.create(owner, { ...card, message: 'zzbanned wishes' });
    const refused = await refusal(service.share(owner, bad.id));
    expect(refused.reason).toBe('refused');
    expect((await service.get(owner, bad.id)).status).toBe('draft');

    const good = await service.create(owner, card);
    const { url } = await service.share(owner, good.id);
    expect(url).toMatch(/^https:\/\/jeiger\.test\/c\?t=[A-Za-z0-9_-]{43}$/u);
    const token = tokenOf(url);
    const [row] = await dataSource.query<{ share_token_hash: string }[]>(
      'SELECT share_token_hash FROM greeting_cards WHERE id = $1',
      [good.id],
    );
    expect(row?.share_token_hash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(await dataSource.query('SELECT * FROM greeting_cards'))).not.toContain(
      token,
    );
  });

  it('shows the card to anybody with the link, ends it on withdraw, and mints anew on a re-share', async () => {
    const { service } = world();
    const owner = randomUUID();
    const created = await service.create(owner, card);
    const first = tokenOf((await service.share(owner, created.id)).url);
    const view = await service.viewShared(first);
    expect(view).toEqual({
      art: 'balloons',
      background: expect.stringMatching(/^#[0-9a-f]{6}$/u),
      accent: expect.stringMatching(/^#[0-9a-f]{6}$/u),
      foreground: expect.stringMatching(/^#(000000|ffffff)$/u),
      font: 'friendly',
      effect: 'confetti',
      message: 'Happy birthday, Ana!',
      toName: 'Ana',
      fromName: 'Ben',
    });
    expect(Object.keys(view)).not.toContain('id');

    await service.withdraw(owner, created.id);
    expect((await refusal(service.viewShared(first))).reason).toBe('not_found');
    const second = tokenOf((await service.share(owner, created.id)).url);
    expect(second).not.toBe(first);
    expect((await service.viewShared(second)).message).toBe('Happy birthday, Ana!');
    expect((await refusal(service.viewShared('not-a-token'))).reason).toBe('not_found');
  });

  it('screens an edit of a shared card again, and lets a draft be edited freely', async () => {
    const { service, scan } = world({ banned: 'zzbanned' });
    const owner = randomUUID();
    const created = await service.create(owner, card);
    await service.update(owner, created.id, { ...card, message: 'zzbanned draft' });
    expect(scan).not.toHaveBeenCalled();
    await service.update(owner, created.id, card);
    const { url } = await service.share(owner, created.id);
    expect(
      (await refusal(service.update(owner, created.id, { ...card, message: 'zzbanned now' })))
        .reason,
    ).toBe('refused');
    expect((await service.viewShared(tokenOf(url))).message).toBe('Happy birthday, Ana!');
  });

  it('refuses a shared row without a hash, and a colour that is both or neither', async () => {
    const owner = randomUUID();
    const insert = (
      palette: string | null,
      hue: number | null,
      status = 'draft',
      hash: string | null = null,
    ) =>
      dataSource.query(
        `INSERT INTO greeting_cards (owner_user_id, palette, custom_hue, font, effect, message, status, share_token_hash)
         VALUES ($1, $2, $3, 'classic', 'none', 'm', $4, $5)`,
        [owner, palette, hue, status, hash],
      );
    await expect(insert('sunset', 10)).rejects.toThrow(/greeting_cards_colour_check/u);
    await expect(insert(null, null)).rejects.toThrow(/greeting_cards_colour_check/u);
    await expect(insert('sunset', null, 'shared', null)).rejects.toThrow(
      /greeting_cards_share_check/u,
    );
    await expect(insert(null, 400)).rejects.toThrow(/greeting_cards_hue_check/u);
  });

  it('erases an account’s cards, and their links with them', async () => {
    const { service } = world();
    const owner = randomUUID();
    const other = randomUUID();
    const mine = await service.create(owner, card);
    await service.create(other, card);
    const token = tokenOf((await service.share(owner, mine.id)).url);
    const registry = new DataRightsRegistry();
    new GreetingCardDataRightsContributor(
      registry,
      dataSource.getRepository(GreetingCardRow),
    ).onModuleInit();
    const exported = await registry.exportAll(owner);
    expect(JSON.stringify(exported)).toContain('Happy birthday, Ana!');
    await registry.eraseAll(owner);
    expect((await refusal(service.viewShared(token))).reason).toBe('not_found');
    expect((await service.list({ userId: other, entitlement: {} as never })).items).toHaveLength(1);
  });

  it('shares nothing when no scanner is there to screen it (fails closed)', async () => {
    const service = new GreetingCardService(
      dataSource.getRepository(GreetingCardRow),
      {
        get: async (key: string) =>
          ({ 'greeting_card.max_per_user': 100, 'greeting_card.message_max_length': 600 })[key],
      } as never,
      { isOn: async () => true } as never,
      { can: async () => ({ allowed: true }) } as never,
      undefined,
    );
    const owner = randomUUID();
    const created = await service.create(owner, card);
    expect((await refusal(service.share(owner, created.id))).reason).toBe('refused');
    expect((await service.get(owner, created.id)).status).toBe('draft');
  });
});
