/**
 * The Talk forum on the web (P88e · TASK-088e; `SOC-4`, feature map §19).
 *
 * Two halves. The URL vocabulary (`lib/forum-view.ts`) is what keeps a
 * hand-edited board link from reaching the API to be refused. The
 * refusal line is what keeps "this city's board is closed" and "you have
 * reached today's limit" from reading as "something went wrong" — and it is
 * held to the contracts' closed list, so a refusal the phone words cannot be
 * one the web forgets.
 */

import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { FORUM_REFUSALS, FORUM_SORTS } from '@jeiger/contracts';

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import {
  boardHref,
  boardParamsOf,
  categoryOptionLabel,
  categoryOptions,
  forumOutcomeOf,
  newThreadHref,
  replyPageOffset,
} from '@/lib/forum-view';

vi.mock('@/actions/forum.actions', () => ({
  startForumThread: vi.fn(),
  editForumThread: vi.fn(),
  withdrawForumThread: vi.fn(),
  replyToForumThread: vi.fn(),
  editForumReply: vi.fn(),
  withdrawForumReply: vi.fn(),
  reportForumPost: vi.fn(),
}));

const { ForumRefusal } = await import('@/components/forum/forum-forms');

const CITY = '11111111-1111-4111-8111-111111111111';
const CATEGORY = '22222222-2222-4222-8222-222222222222';

describe('boardParamsOf', () => {
  it('reads the filters a board link carries', () => {
    expect(boardParamsOf({ city: CITY, category: CATEGORY, sort: 'newest', offset: '40' })).toEqual(
      { cityId: CITY, categoryId: CATEGORY, sort: 'newest', offset: 40 },
    );
  });

  it('falls back on anything hand-edited rather than sending it to be refused', () => {
    expect(
      boardParamsOf({ city: 'not-an-id', category: '1', sort: 'banana', offset: '-3' }),
    ).toEqual({ cityId: undefined, categoryId: undefined, sort: undefined, offset: 0 });
    expect(boardParamsOf({ offset: '2.5' }).offset).toBe(0);
  });

  it('takes the first of a repeated parameter', () => {
    expect(boardParamsOf({ city: [CITY, CATEGORY] }).cityId).toBe(CITY);
  });

  it('round-trips through boardHref for every sort', () => {
    for (const sort of FORUM_SORTS) {
      const params = { cityId: CITY, categoryId: CATEGORY, sort, offset: 20 };
      const query = Object.fromEntries(new URL(boardHref(params), 'https://x.test').searchParams);
      expect(boardParamsOf(query)).toEqual(params);
    }
  });

  it('is the bare path with no filters', () => {
    expect(boardHref({})).toBe('/talk');
    expect(boardHref({ offset: 0 })).toBe('/talk');
    expect(newThreadHref({})).toBe('/talk/new');
    expect(newThreadHref({ cityId: CITY })).toBe(`/talk/new?city=${CITY}`);
  });
});

describe('forumOutcomeOf', () => {
  it('knows its closed list and nothing else', () => {
    expect(forumOutcomeOf('withdrawn')).toBe('withdrawn');
    expect(forumOutcomeOf('deleted')).toBeUndefined();
    expect(forumOutcomeOf(undefined)).toBeUndefined();
  });
});

describe('replyPageOffset', () => {
  it('puts a reply on the page of fifty it falls in', () => {
    expect(replyPageOffset(-1, 50)).toBe(0);
    expect(replyPageOffset(0, 50)).toBe(0);
    expect(replyPageOffset(49, 50)).toBe(0);
    expect(replyPageOffset(50, 50)).toBe(50);
    expect(replyPageOffset(120, 50)).toBe(100);
  });
});

describe('categoryOptions', () => {
  const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('puts each parent before its children, siblings by name', () => {
    const options = categoryOptions([
      { id: id(3), name: 'Pizza', parentId: id(1) },
      { id: id(1), name: 'Restaurants', parentId: null },
      { id: id(2), name: 'Bars', parentId: null },
      { id: id(4), name: 'Italian', parentId: id(1) },
    ]);
    expect(options.map((option) => [option.name, option.depth])).toEqual([
      ['Bars', 0],
      ['Restaurants', 0],
      ['Italian', 1],
      ['Pizza', 1],
    ]);
    expect(categoryOptionLabel(options[2]!)).toBe('  Italian');
  });

  it('offers a category whose parent is missing, and survives a cycle', () => {
    const options = categoryOptions([
      { id: id(5), name: 'Orphan', parentId: id(99) },
      { id: id(6), name: 'A', parentId: id(7) },
      { id: id(7), name: 'B', parentId: id(6) },
    ]);
    expect(options.map((option) => option.name).sort()).toEqual(['A', 'B', 'Orphan']);
  });
});

/* ------------------------------------------------------------ the refusal */

function renderRefusal(result: Parameters<typeof ForumRefusal>[0]['result']) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ForumRefusal result={result} />
    </NextIntlClientProvider>,
  );
}

const refused = (code: string, extra: object = {}) => ({
  ok: false as const,
  message: 'The API said something.',
  fieldErrors: [],
  code,
  ...extra,
});

describe('ForumRefusal', () => {
  it('says the board is closed, not that something broke', () => {
    renderRefusal(refused('flag'));
    expect(screen.getByRole('alert')).toHaveTextContent(
      "This city's board is not taking new posts right now.",
    );
  });

  it('words a spent allowance as a duration, not a clock time', () => {
    const resetsAt = new Date(Date.now() + (2 * 60 + 30) * 60_000 - 1_000).toISOString();
    renderRefusal(refused('quota', { details: { resetsAt, max: '5' } }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      "You have reached today's limit of 5. You can post again in 2 hours 30 minutes.",
    );
  });

  it('points at the fields when the API named them', () => {
    renderRefusal(
      refused('invalid', {
        fieldErrors: [{ path: 'title', code: 'too_long', message: 'Too long.' }],
      }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Please check the fields marked above.');
  });

  it('shows the API’s own sentence for anything it does not word', () => {
    renderRefusal(refused('other'));
    expect(screen.getByRole('alert')).toHaveTextContent('The API said something.');
  });

  it('renders nothing before a submit or after a success', () => {
    const { container } = renderRefusal(undefined);
    expect(container).toBeEmptyDOMElement();
  });

  it('has copy in every locale for each refusal it words by name', () => {
    // `quota`, `invalid` (checkFields) and the four named here; `not_found`
    // and `other` show the API's own sentence.
    const worded = FORUM_REFUSALS.filter(
      (refusal) => !['quota', 'invalid', 'not_found', 'other'].includes(refusal),
    );
    for (const catalogue of [messages, esMessages]) {
      for (const refusal of worded) {
        expect(catalogue.talk.refusal, refusal).toHaveProperty(refusal);
      }
      expect(catalogue.talk.refusal).toHaveProperty('quota');
      expect(catalogue.talk.refusal).toHaveProperty('checkFields');
    }
  });
});
