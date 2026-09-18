/**
 * "Ask match to verify" (`VER-1`, feature map §30 row 1; P70 · TASK-070).
 *
 * Either seat of an active match may ask once; the other seat is told by push
 * and inbox, named by display name; asking a verified person, asking on a
 * match that ended and asking about somebody else's match are refused.
 */

import { describe, expect, it, vi } from 'vitest';

import { DatingRejectedError } from '../../../src/modules/dating/dating-errors.js';
import { MatchVerificationRequestService } from '../../../src/modules/dating/matches/match-verification-request.service.js';
import { FakeMatchChats } from './support/match-fakes.js';

const A = '11111111-2222-4333-8444-555555555555';
const B = '22222222-3333-4444-8555-666666666666';
const STRANGER = '33333333-4444-4555-8666-777777777777';
const MATCH = '44444444-5555-4666-8777-888888888888';

function build(options: { status?: string; targetVerified?: boolean } = {}) {
  const asked = new Set<string>();
  const dataSource = {
    query: vi.fn(async (_sql: string, params: string[]) => {
      const key = `${params[0]}:${params[1]}`;
      if (asked.has(key)) return [];
      asked.add(key);
      return [{ match_id: params[0] }];
    }),
  };
  const matches = {
    find: async (id: string) =>
      id === MATCH ? { id, userA: A, userB: B, status: options.status ?? 'active' } : null,
  };
  const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) };
  const profiles = {
    candidateFactsOf: async () =>
      new Map([
        [A, { displayName: 'Alex', verified: false }],
        [B, { displayName: 'Bo', verified: options.targetVerified ?? false }],
      ]),
  };
  const chats = new FakeMatchChats();
  const service = new MatchVerificationRequestService(
    dataSource as never,
    matches as never,
    notifications as never,
    profiles as never,
    chats,
  );
  return { service, notifications, dataSource, chats };
}

async function reasonOf(work: Promise<unknown>): Promise<string> {
  const error = await work.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(DatingRejectedError);
  const refused = error as DatingRejectedError;
  return `${refused.reason}${refused.details?.reason === undefined ? '' : `:${String(refused.details.reason)}`}`;
}

describe('MatchVerificationRequestService.ask', () => {
  it('tells the other seat once, by name, and answers already_sent after that', async () => {
    const { service, notifications } = build();

    await expect(service.ask(A, MATCH)).resolves.toEqual({ status: 'sent' });
    expect(notifications.trigger).toHaveBeenCalledWith({
      templateKey: 'dating.verification_request',
      recipients: [{ userId: B }],
      variables: { requesterName: 'Alex' },
      idempotencyKey: `verification-request:${MATCH}:${A}`,
    });

    await expect(service.ask(A, MATCH)).resolves.toEqual({ status: 'already_sent' });
    expect(notifications.trigger).toHaveBeenCalledTimes(1);

    // The other seat may ask too; it is their own request.
    await expect(service.ask(B, MATCH)).resolves.toEqual({ status: 'sent' });
  });

  it('refuses somebody else’s match as not found', async () => {
    expect(await reasonOf(build().service.ask(STRANGER, MATCH))).toBe('not_found');
    expect(await reasonOf(build().service.ask(A, STRANGER))).toBe('not_found');
  });

  it('refuses a match that has ended and a match already verified', async () => {
    expect(await reasonOf(build({ status: 'expired' }).service.ask(A, MATCH))).toBe(
      'conflict:match_inactive',
    );
    expect(await reasonOf(build({ targetVerified: true }).service.ask(A, MATCH))).toBe(
      'conflict:already_verified',
    );
  });

  it('keeps the request when the notice cannot be enqueued', async () => {
    const { service, notifications } = build();
    notifications.trigger.mockRejectedValueOnce(new Error('redis is down'));
    await expect(service.ask(A, MATCH)).resolves.toEqual({ status: 'sent' });
  });

  /*
   * P71 · `SOC-2`: the request is also a `verification_request` line in the
   * match chat, attributed to the asker, written once — and a chat that could
   * not take it leaves the request standing.
   */
  it('writes the verification_request line into the match chat once, as the asker', async () => {
    const { service, chats } = build();
    await service.ask(A, MATCH);
    await service.ask(A, MATCH);
    expect(chats.verificationLines).toEqual([{ matchId: MATCH, requesterId: A }]);
  });

  it('keeps the request when the chat line cannot be written', async () => {
    const { service, chats } = build();
    chats.failVerificationLine = true;
    await expect(service.ask(A, MATCH)).resolves.toEqual({ status: 'sent' });
  });
});
