/**
 * `QaService` — the paths `qa.test.ts` leaves: editing, following, reporting
 * through Trust & Safety, a listing with no country, a presenter that drops the
 * question, and an announcement that fails without failing the answer.
 */

import { describe, expect, it, vi } from 'vitest';
import { CONFIG_KEYS } from '@jeiger/contracts';

import { QaRefusedError, QaService } from '../../../src/modules/content/qa/qa.service.js';
import {
  ANSWERER,
  ASKER,
  BUSINESS_ID,
  FakeQaStore,
  fakeBusinessQa,
  fakeCategories,
  fakeDataSource,
  fakeNotifications,
  fakePresenter,
  fakeSubjects,
} from './support/qa-fakes.js';

const principal = (id: string) => ({ id }) as never;

function fakeConfig(overrides: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(
    CONFIG_KEYS.filter((definition) => definition.default !== undefined).map((definition) => [
      definition.key,
      definition.default,
    ]),
  );
  for (const [key, value] of Object.entries(overrides)) values.set(key, value);
  return { get: vi.fn(async (key: string) => values.get(key)) };
}

function harness(
  options: {
    country?: string | null;
    known?: boolean;
    reports?: { file: ReturnType<typeof vi.fn> } | null;
    presenter?: { present: ReturnType<typeof vi.fn> };
    notifications?: ReturnType<typeof fakeNotifications>;
    enabledCategories?: string[];
    ancestorsFail?: boolean;
  } = {},
) {
  const store = new FakeQaStore();
  const flags = { isOn: vi.fn(async () => true) };
  const businesses = fakeBusinessQa();
  if (options.country !== undefined || options.known === false) {
    businesses.facts.mockImplementation(async () =>
      options.known === false
        ? new Map()
        : new Map([
            [
              BUSINESS_ID,
              {
                businessId: BUSINESS_ID,
                name: 'Ramen Bar',
                slug: 'ramen-bar',
                published: true,
                categoryIds: ['c1'],
                country: options.country ?? null,
              },
            ],
          ]),
    );
  }
  const categories = fakeCategories();
  if (options.ancestorsFail === true) {
    categories.ancestors.mockRejectedValue(new Error('taxonomy down'));
  }
  const notifications = options.notifications ?? fakeNotifications();
  const config = fakeConfig(
    options.enabledCategories === undefined
      ? {}
      : { 'qa.enabled_categories': options.enabledCategories },
  );
  const service = new QaService(
    fakeDataSource() as never,
    store as never,
    (options.presenter ?? fakePresenter()) as never,
    config as never,
    flags as never,
    fakeSubjects() as never,
    categories as never,
    notifications as never,
    businesses as never,
    (options.reports ?? null) as never,
  );
  return { service, store, flags, config, notifications };
}

async function seed(store: FakeQaStore) {
  const question = await store.insertQuestion({
    businessId: BUSINESS_ID,
    authorId: ASKER,
    body: 'Parking?',
  });
  const answer = await store.insertAnswer({
    questionId: question.id,
    businessId: BUSINESS_ID,
    authorId: ANSWERER,
    body: 'Yes',
  });
  return { questionId: question.id, answerId: answer.id };
}

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof QaRefusedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the subject', () => {
  it('refuses a listing the port does not know', async () => {
    const h = harness({ known: false });
    expect(await reasonOf(async () => h.service.rules(BUSINESS_ID, null))).toBe('not_found');
  });

  it('asks a listing with no country without a region or a country', async () => {
    const h = harness({ country: null });
    const rules = await h.service.rules(BUSINESS_ID, null);
    expect(rules.canAsk).toBe(false);
    expect(h.flags.isOn).toHaveBeenCalledWith('business_qa', {});
    expect(h.config.get).toHaveBeenCalledWith('qa.limits', {});
  });

  it('reads an unresolvable category as closed when a rule is set', async () => {
    const h = harness({ enabledCategories: ['c1'], ancestorsFail: true });
    expect((await h.service.rules(BUSINESS_ID, principal(ASKER))).canAsk).toBe(false);
  });
});

describe('reading one question', () => {
  it('refuses when the presenter answers nothing', async () => {
    const h = harness({ presenter: { present: vi.fn(async () => []) } });
    const { questionId } = await seed(h.store);
    expect(await reasonOf(async () => h.service.get(questionId, null))).toBe('not_found');
  });

  it('refuses an ask whose presenter drops the new question', async () => {
    const h = harness({ presenter: { present: vi.fn(async () => []) } });
    expect(await reasonOf(async () => h.service.ask(BUSINESS_ID, principal(ASKER), 'Hi?'))).toBe(
      'not_found',
    );
  });
});

describe('editing', () => {
  it('rewords a question within the question limit', async () => {
    const h = harness();
    const { questionId } = await seed(h.store);
    const updated = await h.service.edit('question', questionId, principal(ASKER), 'Parking??');
    expect(updated.id).toBe(questionId);
    expect(h.store.questions.get(questionId)?.body).toBe('Parking??');
  });

  it('rewords an answer and answers with its question', async () => {
    const h = harness();
    const { questionId, answerId } = await seed(h.store);
    const updated = await h.service.edit('answer', answerId, principal(ANSWERER), 'Yes, free');
    expect(updated.id).toBe(questionId);
    expect(h.store.answers.get(answerId)?.body).toBe('Yes, free');
  });

  it('refuses a body over the answer limit, somebody else’s post and a missing one', async () => {
    const h = harness();
    const { answerId, questionId } = await seed(h.store);
    expect(
      await reasonOf(async () =>
        h.service.edit('answer', answerId, principal(ANSWERER), 'x'.repeat(100_000)),
      ),
    ).toBe('too_long');
    expect(
      await reasonOf(async () => h.service.edit('question', questionId, principal(ANSWERER), 'x')),
    ).toBe('not_author');
    expect(
      await reasonOf(async () => h.service.edit('answer', 'missing', principal(ANSWERER), 'x')),
    ).toBe('not_found');
  });

  it('refuses a withdrawn post', async () => {
    const h = harness();
    const { answerId } = await seed(h.store);
    await h.store.tombstone('answer', answerId);
    expect(
      await reasonOf(async () => h.service.edit('answer', answerId, principal(ANSWERER), 'x')),
    ).toBe('gone');
  });
});

describe('following', () => {
  it('follows and unfollows a published question', async () => {
    const h = harness();
    const { questionId } = await seed(h.store);
    await h.service.setFollow(questionId, principal(ANSWERER), true);
    expect(await h.store.followerIds(questionId)).toContain(ANSWERER);
    await h.service.setFollow(questionId, principal(ANSWERER), false);
    expect(await h.store.followerIds(questionId)).not.toContain(ANSWERER);
  });

  it('refuses a missing question and a withdrawn one', async () => {
    const h = harness();
    const { questionId } = await seed(h.store);
    expect(await reasonOf(async () => h.service.setFollow('missing', principal(ASKER), true))).toBe(
      'not_found',
    );
    await h.store.tombstone('question', questionId);
    expect(
      await reasonOf(async () => h.service.setFollow(questionId, principal(ASKER), true)),
    ).toBe('gone');
  });
});

describe('reporting', () => {
  it('files a question report with Trust & Safety in the listing’s region', async () => {
    const reports = {
      file: vi.fn(async (_actor: string, _report: unknown, _context: unknown) => ({
        caseId: 'case-1',
      })),
    };
    const h = harness({ reports });
    const { questionId, answerId } = await seed(h.store);

    expect(
      await h.service.report('question', questionId, principal(ANSWERER), {
        reason: 'spam',
        note: 'ads',
      }),
    ).toEqual({ caseId: 'case-1' });
    expect(reports.file).toHaveBeenCalledWith(
      ANSWERER,
      { entityType: 'qa', entityId: questionId, reason: 'spam', note: 'ads' },
      { region: 'US' },
    );

    await h.service.report('answer', answerId, principal(ASKER), { reason: 'rude' });
    expect(reports.file.mock.calls[1]?.[1]).toEqual({
      entityType: 'qa',
      entityId: answerId,
      reason: 'rude',
    });
  });

  it('refuses a missing post, and refuses to file where no Trust module exists', async () => {
    const h = harness();
    const { answerId } = await seed(h.store);
    expect(
      await reasonOf(async () =>
        h.service.report('question', 'missing', principal(ASKER), { reason: 'spam' }),
      ),
    ).toBe('not_found');
    expect(
      await reasonOf(async () =>
        h.service.report('answer', answerId, principal(ASKER), { reason: 'spam' }),
      ),
    ).toBe('not_found');
  });
});

describe('removal', () => {
  it('writes no audit hook for a question removal that has no answer count to fix', async () => {
    const h = harness();
    const { questionId } = await seed(h.store);
    expect(await h.service.applyRemoval('question', questionId, null, 'spam')).toBe(true);
    expect(await h.service.applyRemoval('question', questionId, null, 'spam')).toBe(false);
  });
});

describe('announcing an answer', () => {
  it('tells followers but not the actor, without a country for a country-less listing', async () => {
    const notifications = fakeNotifications();
    const h = harness({ country: null, notifications });
    const { questionId } = await seed(h.store);
    await h.store.follow(questionId, ASKER);
    await h.store.follow(questionId, 'follower');

    await h.service.answer(questionId, principal(ANSWERER), 'Round the back');

    const recipients = notifications.trigger.mock.calls.map(
      (call) => (call[0] as { recipients: { userId: string; country?: string }[] }).recipients[0],
    );
    expect(recipients).toEqual(expect.arrayContaining([{ userId: ASKER }, { userId: 'follower' }]));
    expect(recipients.some((r) => r?.userId === ANSWERER)).toBe(false);
    const asker = notifications.sent.find((s) => s.userId === ASKER);
    expect(asker?.variables.isAsker).toBe('yes');
    expect(notifications.sent.find((s) => s.userId === 'follower')?.variables.isAsker).toBe('');
  });

  it('keeps the answer when a notice or the follower read fails', async () => {
    const notifications = fakeNotifications();
    notifications.trigger.mockRejectedValue('queue down');
    const h = harness({ notifications });
    const { questionId } = await seed(h.store);
    await h.store.follow(questionId, ASKER);
    await expect(h.service.answer(questionId, principal(ANSWERER), 'Yes')).resolves.toBeDefined();

    const failing = harness();
    const seeded = await seed(failing.store);
    vi.spyOn(failing.store, 'followerIds').mockRejectedValue(new Error('db'));
    await expect(
      failing.service.answer(seeded.questionId, principal(ANSWERER), 'Yes'),
    ).resolves.toBeDefined();
    expect(failing.notifications.trigger).not.toHaveBeenCalled();
  });

  it('excerpts a long answer to one line', async () => {
    const notifications = fakeNotifications();
    const h = harness({ notifications });
    const { questionId } = await seed(h.store);
    await h.store.follow(questionId, ASKER);
    await h.service.answer(questionId, principal(ANSWERER), `a\n${'b'.repeat(300)}`);
    const excerpt = notifications.sent[0]?.variables.answerExcerpt as string;
    expect(excerpt).toHaveLength(140);
    expect(excerpt.endsWith('…')).toBe(true);
    expect(excerpt.startsWith('a b')).toBe(true);
  });
});
