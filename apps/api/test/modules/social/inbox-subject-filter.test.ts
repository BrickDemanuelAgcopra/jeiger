/**
 * `GET /businesses/:id/inbox?subjectType=` — filtering the unified inbox by what
 * a thread is *about* (`INB-1`, feature map §24; P54).
 *
 * ## Why this is at the API and not in the dashboard
 *
 * The obvious implementation is for the business console to read a page and
 * keep the rows whose `subjectType` matches. It is wrong under pagination: the
 * page comes back with 25 rows, three of which are venue requests, and the
 * screen renders three — while the other twelve sit on page two, unreachable
 * because the filter that would have found them never reached the query. "No
 * venue requests" for a venue that has fifteen is the failure this route exists
 * to prevent.
 *
 * ## `none` is the interesting value
 *
 * `conversations.subject_type` is NULL for a customer's own message, and NULL is
 * not something a query string can carry. So the vocabulary has a literal for
 * it, and it has to become `IS NULL` rather than `= 'none'` — which would match
 * nothing at all and look exactly like an empty inbox.
 *
 * The SQL is asserted through a recording query builder rather than a database:
 * what is worth defending is the *predicate the store builds*, and a
 * Testcontainers round trip would not say anything more about it.
 */

import { describe, expect, it, vi } from 'vitest';
import { INBOX_SUBJECT_FILTERS, NO_THREAD_SUBJECT } from '@jeiger/contracts';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import { ConversationStore } from '../../../src/modules/social/messaging/conversation.store.js';
import { BusinessInboxQueryDto } from '../../../src/modules/social/dto/messaging.dto.js';

const BUSINESS = 'dddddddd-0000-4000-8000-00000000d001';

/** Every `andWhere` the store called, with the parameters it bound. */
interface Recorded {
  readonly clauses: string[];
  readonly params: Record<string, unknown>;
}

function recordingStore(): { store: ConversationStore; recorded: Recorded } {
  const recorded: Recorded = { clauses: [], params: {} };
  const builder = {
    where(clause: string, params?: Record<string, unknown>) {
      recorded.clauses.push(clause);
      Object.assign(recorded.params, params ?? {});
      return this;
    },
    andWhere(clause: string, params?: Record<string, unknown>) {
      recorded.clauses.push(clause);
      Object.assign(recorded.params, params ?? {});
      return this;
    },
    orderBy: () => builder,
    addOrderBy: () => builder,
    limit: () => builder,
    offset: () => builder,
    getManyAndCount: async () => [[], 0] as [never[], number],
  };
  const repository = { createQueryBuilder: vi.fn(() => builder) };
  const store = new ConversationStore(repository as never, {} as never);
  return { store, recorded };
}

async function inboxClauses(subjectType?: string): Promise<Recorded> {
  const { store, recorded } = recordingStore();
  await store.inbox({ businessId: BUSINESS, subjectType }, 25, 0);
  return recorded;
}

describe('the inbox subject filter', () => {
  it('adds no clause when nothing was asked for', async () => {
    const { clauses } = await inboxClauses(undefined);
    expect(clauses.some((clause) => clause.includes('subject_type'))).toBe(false);
  });

  it('matches the column for a catalogued subject type', async () => {
    const { clauses, params } = await inboxClauses('venue_booking');
    expect(clauses).toContain('conversation.subject_type = :subjectType');
    expect(params['subjectType']).toBe('venue_booking');
  });

  it('becomes IS NULL for `none`, never a comparison against the literal', async () => {
    const { clauses, params } = await inboxClauses(NO_THREAD_SUBJECT);
    expect(clauses).toContain('conversation.subject_type IS NULL');
    expect(clauses).not.toContain('conversation.subject_type = :subjectType');
    expect(params['subjectType']).toBeUndefined();
  });

  it('leaves the business scope and the kind in place whatever is filtered', async () => {
    for (const value of [undefined, ...INBOX_SUBJECT_FILTERS]) {
      // eslint-disable-next-line no-await-in-loop -- one store per case, by design
      const { clauses, params } = await inboxClauses(value);
      expect(clauses).toContain(`conversation.kind = 'user_business'`);
      expect(clauses).toContain('conversation.business_id = :businessId');
      expect(params['businessId']).toBe(BUSINESS);
    }
  });
});

/** The properties `ValidationPipe` would refuse, for one query string. */
async function errorsFor(query: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(BusinessInboxQueryDto, query);
  const failures = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  return failures.map((failure) => failure.property);
}

describe('what the route accepts', () => {
  it.each(INBOX_SUBJECT_FILTERS)('accepts %s', async (value) => {
    expect(await errorsFor({ subjectType: value })).toEqual([]);
  });

  it('accepts a query with no subject type at all', async () => {
    expect(await errorsFor({})).toEqual([]);
  });

  it('refuses a subject type nothing routes, rather than filtering on it', async () => {
    // A value the API silently accepted would answer an empty inbox, which
    // reads as "you have no messages" rather than "that filter is not a thing".
    expect(await errorsFor({ subjectType: 'quote_request' })).toEqual(['subjectType']);
    expect(await errorsFor({ subjectType: 'venue_booking; drop table' })).toEqual(['subjectType']);
  });
});
