/**
 * The three events `modules/social` publishes.
 *
 * Two properties, and both are about what is *not* on the wire. A Redis stream
 * is read by every consumer group in the platform, so `message.sent` carries
 * ids and never a body, and `social.blocked` carries a pair and never a
 * direction anybody could render — a person who blocks someone has not agreed
 * to tell them so.
 *
 * The third is the publisher's failure posture: the write is already committed
 * when these are called, so a failed publish is logged and never thrown. An
 * event bus that could fail a request would make a cache-invalidation concern
 * into a user-visible error.
 */

import { describe, expect, it, vi } from 'vitest';

import { SocialEvents } from '../../../src/modules/social/social.events.js';
import { ALICE, BOB, BUSINESS, CONVERSATION } from './support/social-fakes.js';

type PublishCall = [{ name: string; payload: Record<string, unknown> }];

function build(publish: ReturnType<typeof vi.fn> = vi.fn(async () => ({}))) {
  return {
    publish: publish as unknown as { mock: { calls: PublishCall[] } } & typeof publish,
    events: new SocialEvents({ publish } as never),
  };
}

describe('social.blocked', () => {
  it('names the pair in a stable order and says only whether it is active', async () => {
    const { publish, events } = build();
    await events.blocked(BOB, ALICE, true);

    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'social.blocked',
        actor: { type: 'user', id: BOB },
        subject: { type: 'user', id: ALICE },
        payload: { userIds: [ALICE, BOB].toSorted(), active: true },
      }),
    );
  });

  it('carries no reason', async () => {
    const { publish, events } = build();
    await events.blocked(ALICE, BOB, false);

    const envelope = publish.mock.calls[0]?.[0];
    expect(Object.keys(envelope?.payload ?? {}).toSorted()).toEqual(['active', 'userIds']);
  });
});

describe('message.sent', () => {
  it('names the conversation, the message and the recipients — and no text', async () => {
    const { publish, events } = build();
    await events.messageSent({
      conversationId: CONVERSATION,
      messageId: 'm1',
      senderId: ALICE,
      kind: 'user_business',
      messageKind: 'text',
      businessId: BUSINESS,
      recipientIds: [BOB],
    });

    const envelope = publish.mock.calls[0]?.[0];
    expect(envelope?.payload).toEqual({
      conversationId: CONVERSATION,
      messageId: 'm1',
      kind: 'user_business',
      messageKind: 'text',
      senderId: ALICE,
      businessId: BUSINESS,
      recipientIds: [BOB],
    });
    expect(Object.keys(envelope?.payload ?? {})).not.toContain('body');
  });

  /*
   * P71. The author travels, which P67's first-move backstop reads (it never
   * did before — the listener answered "not a match" for every real
   * envelope); a `system` line names nobody.
   */
  it('names the author, and nobody for a system line', async () => {
    const { publish, events } = build();
    await events.messageSent({
      conversationId: CONVERSATION,
      messageId: 'm2',
      senderId: ALICE,
      kind: 'match',
      messageKind: 'system',
      businessId: null,
      recipientIds: [BOB],
    });
    const payload = publish.mock.calls[0]?.[0]?.payload as {
      senderId: unknown;
      messageKind: unknown;
    };
    expect(payload.senderId).toBeNull();
    expect(payload.messageKind).toBe('system');
  });
});

describe('conversation.updated', () => {
  it('is one name with a `change`, rather than six names', async () => {
    const { publish, events } = build();
    for (const change of ['created', 'status_changed', 'participant_left'] as const) {
      // eslint-disable-next-line no-await-in-loop
      await events.conversationUpdated({
        conversationId: CONVERSATION,
        change,
        actorId: ALICE,
        kind: 'direct',
        businessId: null,
        status: null,
      });
    }

    const names = publish.mock.calls.map((call) => call[0]?.name);
    expect(new Set(names)).toEqual(new Set(['conversation.updated']));
  });
});

describe('when the bus is unreachable', () => {
  it('logs and never throws, because the write is already committed', async () => {
    const publish = vi.fn(async () => {
      throw new Error('redis is unavailable');
    });
    const { events } = build(publish as never);

    await expect(events.blocked(ALICE, BOB, true)).resolves.toBeUndefined();
    await expect(
      events.messageSent({
        conversationId: CONVERSATION,
        messageId: 'm1',
        senderId: ALICE,
        kind: 'direct',
        messageKind: 'text',
        businessId: null,
        recipientIds: [BOB],
      }),
    ).resolves.toBeUndefined();
    await expect(
      events.conversationUpdated({
        conversationId: CONVERSATION,
        change: 'created',
        actorId: ALICE,
        kind: 'direct',
        businessId: null,
        status: null,
      }),
    ).resolves.toBeUndefined();
  });
});
