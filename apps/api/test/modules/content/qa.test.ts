/**
 * Business Q&A's rules (`QA-1`; P83a · TASK-083a; ADR-091).
 *
 * Every test here is about a decision the *service* makes, against fakes that
 * hold the properties the real schema does — the split `reviews.test.ts` makes,
 * with the integration suite covering the SQL.
 *
 * The four gates, the tombstone rule, the self-vote refusal, the follow
 * fan-out and the erasure are each one `it`, because each is a sentence
 * somebody wrote in a document and each is separately breakable.
 */

import { describe, expect, it, vi } from 'vitest';
import { CONFIG_KEYS } from '@jeiger/contracts';

import { QaRefusedError, QaService } from '../../../src/modules/content/qa/qa.service.js';
import { QaDataRightsContributor } from '../../../src/modules/content/qa/qa-data-rights.contributor.js';
import {
  ANSWERER,
  ASKER,
  BUSINESS_ID,
  CATEGORY,
  FakeQaStore,
  fakeBusinessQa,
  fakeCategories,
  fakeDataSource,
  fakeNotifications,
  fakePresenter,
  fakeSubjects,
} from './support/qa-fakes.js';

const principal = (id: string) => ({ id }) as never;

/** A `ConfigStore` over the catalogue defaults, with overrides. */
function fakeConfig(overrides: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(
    CONFIG_KEYS.filter((definition) => definition.default !== undefined).map((definition) => [
      definition.key,
      definition.default,
    ]),
  );
  for (const [key, value] of Object.entries(overrides)) values.set(key, value);
  return { values, get: async (key: string) => values.get(key) };
}

interface Harness {
  service: QaService;
  store: FakeQaStore;
  flags: { isOn: ReturnType<typeof vi.fn> };
  subjects: ReturnType<typeof fakeSubjects>;
  notifications: ReturnType<typeof fakeNotifications>;
  businesses: ReturnType<typeof fakeBusinessQa>;
  config: ReturnType<typeof fakeConfig>;
}

function harness(
  options: {
    config?: Record<string, unknown>;
    flagOn?: boolean;
    visible?: boolean;
    categoryIds?: readonly string[];
    categoryPath?: readonly string[];
  } = {},
): Harness {
  const store = new FakeQaStore();
  const flags = { isOn: vi.fn(async () => options.flagOn ?? true) };
  const subjects = fakeSubjects(options.visible ?? true);
  const notifications = fakeNotifications();
  const businesses = fakeBusinessQa(
    options.categoryIds === undefined ? {} : { categoryIds: options.categoryIds },
  );
  const config = fakeConfig(options.config ?? {});

  const service = new QaService(
    fakeDataSource() as never,
    store as never,
    fakePresenter() as never,
    config as never,
    flags as never,
    subjects as never,
    fakeCategories(options.categoryPath) as never,
    notifications as never,
    businesses as never,
    null,
  );

  return { service, store, flags, subjects, notifications, businesses, config };
}

/** A question and, optionally, an answer to it. */
async function seed(h: Harness): Promise<{ questionId: string; answerId: string }> {
  const question = await h.store.insertQuestion({
    businessId: BUSINESS_ID,
    authorId: ASKER,
    body: 'Do you have parking?',
  });
  await h.store.follow(question.id, ASKER);
  const answer = await h.store.insertAnswer({
    questionId: question.id,
    businessId: BUSINESS_ID,
    authorId: ANSWERER,
    body: 'Yes, there is a lot behind the building.',
  });
  await h.store.recomputeAnswerCount(question.id);
  return { questionId: question.id, answerId: answer.id };
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof QaRefusedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

/* ------------------------------------------------------------- the gates */

describe('what has to be true before anybody may ask', () => {
  it('refuses everything while the flag is off, reads included', async () => {
    const h = harness({ flagOn: false });
    expect(await refusal(async () => h.service.list(BUSINESS_ID, null, page()))).toBe('disabled');
    expect(
      await refusal(async () => h.service.ask(BUSINESS_ID, principal(ASKER), 'Parking?')),
    ).toBe('disabled');
  });

  it('is a 404, not a 403, for a listing the viewer may not see', async () => {
    const h = harness({ visible: false });
    expect(await refusal(async () => h.service.list(BUSINESS_ID, null, page()))).toBe('not_found');
  });

  it('lets an empty category list mean every category', async () => {
    const h = harness({ config: { 'qa.enabled_categories': [] } });
    await expect(h.service.ask(BUSINESS_ID, principal(ASKER), 'Parking?')).resolves.toBeDefined();
  });

  it('refuses a new question where the category is not enabled, and still serves the old ones', async () => {
    const h = harness({
      config: { 'qa.enabled_categories': ['a-category-this-listing-is-not-in'] },
    });
    await seed(h);

    expect(
      await refusal(async () => h.service.ask(BUSINESS_ID, principal(ASKER), 'Parking?')),
    ).toBe('category');
    // Turning a category off stops new questions; it does not hide the answers
    // people already gave.
    const listed = await h.service.list(BUSINESS_ID, null, page());
    expect(listed.items).toHaveLength(1);
  });

  it('allows a listing whose enabled category is an ancestor, not the leaf', async () => {
    const h = harness({
      config: { 'qa.enabled_categories': ['food'] },
      categoryPath: ['food', CATEGORY],
    });
    await expect(h.service.ask(BUSINESS_ID, principal(ASKER), 'Parking?')).resolves.toBeDefined();
  });

  it('refuses once the day’s allowance is spent, per kind', async () => {
    const h = harness({ config: { 'qa.limits': limits({ questionsPerDay: 2 }) } });
    h.store.written = { business_questions: 2 };
    expect(
      await refusal(async () => h.service.ask(BUSINESS_ID, principal(ASKER), 'Parking?')),
    ).toBe('limit');
  });

  it('refuses a body longer than the operator’s limit, not only the ceiling', async () => {
    const h = harness({ config: { 'qa.limits': limits({ questionMax: 10 }) } });
    expect(
      await refusal(async () =>
        h.service.ask(BUSINESS_ID, principal(ASKER), 'This is far longer than ten'),
      ),
    ).toBe('too_long');
  });
});

/* ------------------------------------------------------------- the rules */

describe('the rules a composer reads rather than copies', () => {
  it('answers the operator’s lengths, not the wire ceilings', async () => {
    const h = harness({ config: { 'qa.limits': limits({ questionMax: 300, answerMax: 900 }) } });

    const rules = await h.service.rules(BUSINESS_ID, principal(ASKER));

    // The ceilings are 1 000 and 20 000. A form built from those would accept
    // three times what this deployment takes.
    expect(rules).toEqual({ canAsk: true, questionMax: 300, answerMax: 900 });
  });

  it('says a signed-out reader may not ask, without refusing the read', async () => {
    const h = harness();
    await expect(h.service.rules(BUSINESS_ID, null)).resolves.toMatchObject({ canAsk: false });
  });

  it('says no on a listing whose category has no Q&A section — and still reads', async () => {
    const h = harness({
      config: { 'qa.enabled_categories': ['a-category-this-listing-is-not-in'] },
    });

    // The read is not the write: `requireCategory: false`, so this answers
    // rather than throwing `category` the way `ask` does.
    await expect(h.service.rules(BUSINESS_ID, principal(ASKER))).resolves.toMatchObject({
      canAsk: false,
    });
  });

  it('is a 503’s refusal while the flag is off, so a surface draws no section at all', async () => {
    const h = harness({ flagOn: false });
    expect(await refusal(async () => h.service.rules(BUSINESS_ID, principal(ASKER)))).toBe(
      'disabled',
    );
  });
});

describe('asking and answering', () => {
  it('makes the asker follow their own question', async () => {
    const h = harness();
    await h.service.ask(BUSINESS_ID, principal(ASKER), 'Parking?');
    const [questionId] = [...h.store.questions.keys()];
    expect(await h.store.followerIds(questionId!)).toEqual([ASKER]);
  });

  it('makes the answerer follow it too, and recomputes the count', async () => {
    const h = harness();
    const question = await h.store.insertQuestion({
      businessId: BUSINESS_ID,
      authorId: ASKER,
      body: 'Parking?',
    });
    await h.store.follow(question.id, ASKER);

    await h.service.answer(question.id, principal(ANSWERER), 'Yes, behind the building.');

    expect((await h.store.followerIds(question.id)).toSorted()).toEqual(
      [ASKER, ANSWERER].toSorted(),
    );
    expect(h.store.questions.get(question.id)?.answerCount).toBe(1);
  });

  it('refuses an answer to a withdrawn question', async () => {
    const h = harness();
    const { questionId } = await seed(h);
    await h.store.tombstone('question', questionId);
    expect(
      await refusal(async () => h.service.answer(questionId, principal(ANSWERER), 'Yes.')),
    ).toBe('gone');
  });
});

describe('withdrawing a post', () => {
  it('removes a question nobody answered outright', async () => {
    const h = harness();
    const question = await h.store.insertQuestion({
      businessId: BUSINESS_ID,
      authorId: ASKER,
      body: 'Parking?',
    });
    await h.service.remove('question', question.id, principal(ASKER));
    expect(h.store.questions.has(question.id)).toBe(false);
  });

  it('tombstones a question that has answers, so the answers keep their place', async () => {
    const h = harness();
    const { questionId, answerId } = await seed(h);

    await h.service.remove('question', questionId, principal(ASKER));

    const row = h.store.questions.get(questionId);
    expect(row?.status).toBe('deleted');
    expect(row?.body).toBeNull();
    expect(h.store.answers.get(answerId)?.status).toBe('published');
  });

  it('recomputes the question’s count when an answer is withdrawn', async () => {
    const h = harness();
    const { questionId, answerId } = await seed(h);
    expect(h.store.questions.get(questionId)?.answerCount).toBe(1);

    await h.service.remove('answer', answerId, principal(ANSWERER));
    expect(h.store.questions.get(questionId)?.answerCount).toBe(0);
  });

  it('refuses to let somebody withdraw a post that is not theirs', async () => {
    const h = harness();
    const { answerId } = await seed(h);
    expect(await refusal(async () => h.service.remove('answer', answerId, principal(ASKER)))).toBe(
      'not_author',
    );
  });
});

describe('the helpful vote', () => {
  it('refuses a vote on your own answer', async () => {
    const h = harness();
    const { answerId } = await seed(h);
    expect(await refusal(async () => h.service.vote(answerId, principal(ANSWERER), true))).toBe(
      'own_answer',
    );
  });

  it('counts one vote per person however often they press it', async () => {
    const h = harness();
    const { answerId } = await seed(h);

    expect(await h.service.vote(answerId, principal(ASKER), true)).toBe(1);
    expect(await h.service.vote(answerId, principal(ASKER), true)).toBe(1);
    expect(await h.service.vote(answerId, principal(ASKER), false)).toBe(0);
  });

  it('refuses a vote on a withdrawn answer', async () => {
    const h = harness();
    const { answerId } = await seed(h);
    await h.store.tombstone('answer', answerId);
    expect(await refusal(async () => h.service.vote(answerId, principal(ASKER), true))).toBe(
      'not_found',
    );
  });
});

/* ------------------------------------------------------------ the notice */

describe('the new-answer notice', () => {
  it('tells the asker and every follower, one trigger each, and never the actor', async () => {
    const h = harness();
    const question = await h.store.insertQuestion({
      businessId: BUSINESS_ID,
      authorId: ASKER,
      body: 'Do you have parking?',
    });
    await h.store.follow(question.id, ASKER);
    await h.store.follow(question.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

    await h.service.answer(question.id, principal(ANSWERER), 'Yes, behind the building.');

    // The answerer follows the question as a side effect of answering, and is
    // still not told about their own answer.
    expect(h.notifications.sent.map((sent) => sent.userId).toSorted()).toEqual(
      [ASKER, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'].toSorted(),
    );
    expect(new Set(h.notifications.sent.map((sent) => sent.templateKey))).toEqual(
      new Set(['reviews_content.qa_answer']),
    );
  });

  it('says a different sentence to the asker than to a follower', async () => {
    const h = harness();
    const question = await h.store.insertQuestion({
      businessId: BUSINESS_ID,
      authorId: ASKER,
      body: 'Do you have parking?',
    });
    await h.store.follow(question.id, ASKER);
    await h.store.follow(question.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

    await h.service.answer(question.id, principal(ANSWERER), 'Yes.');

    const asker = h.notifications.sent.find((sent) => sent.userId === ASKER);
    const follower = h.notifications.sent.find((sent) => sent.userId !== ASKER);
    expect(asker?.variables.isAsker).toBe('yes');
    expect(follower?.variables.isAsker).toBe('');
  });

  it('carries the slug and the id the deep-link path is built from, never a URL', async () => {
    const h = harness();
    const question = await h.store.insertQuestion({
      businessId: BUSINESS_ID,
      authorId: ASKER,
      body: 'Parking?',
    });
    await h.store.follow(question.id, ASKER);

    await h.service.answer(question.id, principal(ANSWERER), 'Yes.');

    const variables = h.notifications.sent[0]?.variables ?? {};
    expect(variables.businessSlug).toBe('ramen-bar');
    expect(variables.questionId).toBe(question.id);
    // PRD §12 q541: a variable holding a whole URL is read as no link at all.
    for (const value of Object.values(variables)) {
      expect(String(value)).not.toMatch(/^https?:\/\//u);
    }
  });

  it('does not fail the answer when the notice cannot be sent', async () => {
    const h = harness();
    const question = await h.store.insertQuestion({
      businessId: BUSINESS_ID,
      authorId: ASKER,
      body: 'Parking?',
    });
    await h.store.follow(question.id, ASKER);
    h.notifications.trigger.mockRejectedValue(new Error('redis is away'));

    await expect(h.service.answer(question.id, principal(ANSWERER), 'Yes.')).resolves.toBeDefined();
    expect(h.store.questions.get(question.id)?.answerCount).toBe(1);
  });
});

/* --------------------------------------------------------- the moderator */

describe('a moderator’s removal', () => {
  it('keeps the reason on the row and shows the body to nobody', async () => {
    const h = harness();
    const { answerId } = await seed(h);

    expect(await h.service.applyRemoval('answer', answerId, OWNER_ID, 'Abusive')).toBe(true);
    const row = h.store.answers.get(answerId);
    expect(row?.status).toBe('removed');
    expect(row?.body).toBeNull();
    expect(row?.removalReason).toBe('Abusive');
  });

  it('applies once, so a redelivered trust.action writes no second receipt', async () => {
    const h = harness();
    const { answerId } = await seed(h);
    const audit = vi.fn(async () => undefined);

    expect(await h.service.applyRemoval('answer', answerId, OWNER_ID, 'Abusive', audit)).toBe(true);
    expect(await h.service.applyRemoval('answer', answerId, OWNER_ID, 'Abusive', audit)).toBe(
      false,
    );
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it('recomputes the question’s count when an answer is removed', async () => {
    const h = harness();
    const { questionId, answerId } = await seed(h);
    await h.service.applyRemoval('answer', answerId, OWNER_ID, 'Abusive');
    expect(h.store.questions.get(questionId)?.answerCount).toBe(0);
  });
});

/* ------------------------------------------------------------- erasure */

describe('erasure (AUTH-6)', () => {
  it('tombstones what the person wrote rather than deleting other people’s threads', async () => {
    const h = harness();
    const { questionId, answerId } = await seed(h);
    await h.store.addVote(answerId, ASKER);

    const contributor = new QaDataRightsContributor(
      fakeDataSource() as never,
      h.store as never,
      { register: vi.fn() } as never,
    );
    const outcome = await (
      contributor as unknown as { erase(userId: string): Promise<Record<string, unknown>> }
    ).erase(ASKER);

    // The question survives as a bodiless, bylineless tombstone, so the answer
    // beneath it keeps its place.
    const question = h.store.questions.get(questionId);
    expect(question?.status).toBe('deleted');
    expect(question?.body).toBeNull();
    expect(question?.authorId).toBeNull();
    expect(h.store.answers.get(answerId)?.status).toBe('published');

    // The vote goes, and the counter it was holding up goes with it.
    expect(h.store.answers.get(answerId)?.helpfulCount).toBe(0);
    expect(outcome.removed).toEqual({ business_answer_votes: 1 });
    expect(outcome.retained).toEqual({ business_questions: 1, business_answers: 0 });
  });

  it('succeeds again on a redelivery, having nothing left to do', async () => {
    const h = harness();
    await seed(h);
    const contributor = new QaDataRightsContributor(
      fakeDataSource() as never,
      h.store as never,
      { register: vi.fn() } as never,
    );
    const erase = (
      contributor as unknown as { erase(userId: string): Promise<unknown> }
    ).erase.bind(contributor);

    await erase(ASKER);
    await expect(erase(ASKER)).resolves.toBeDefined();
  });
});

const OWNER_ID = '99999999-9999-4999-8999-999999999999';

function page() {
  return { limit: 20, offset: 0, sort: 'helpful' as const };
}

function limits(overrides: Record<string, number>) {
  return {
    questionsPerDay: 10,
    answersPerDay: 30,
    questionMax: 500,
    answerMax: 2000,
    answersPerQuestion: 3,
    ...overrides,
  };
}
