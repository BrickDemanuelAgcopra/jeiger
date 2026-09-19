/**
 * `ConversationsController` — the parts `social.controllers.test.ts` leaves out.
 *
 * That suite pins the plain refusals. What remains is the half of the send path
 * P67 and P71 added, and each line of it is a decision a client draws from:
 *
 * - a malformed `extra` is a **400 naming the field** (`extra.gifId`), and an
 *   extra plus attachments is refused before any service is asked;
 * - a catalogue question's locale travels into the send context, and nothing
 *   else's does;
 * - a locked gated chat is a **403 carrying the owner's closed reason**, a
 *   restricted sender is a 403 (never a 429 a client would retry for ever), and
 *   Review Before You Send is a **422 with the closed review code**;
 * - a chat extra's refusal is 403 for a flag, 503 for a provider, 400 for the
 *   rest;
 * - cursors and timestamps cross the wire as ISO strings, and a refusal the
 *   controller does not know passes through untranslated.
 */

import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  UnprocessableEntityException,
  type HttpException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import {
  chatExtraHttpError,
  ConversationsController,
} from '../../../src/modules/social/messaging/conversations.controller.js';
import { ChatExtraRejectedError } from '../../../src/modules/social/messaging/extras/chat-extras.service.js';
import { MessageRejectedError } from '../../../src/modules/social/messaging/message.service.js';
import { ALICE, BOB, BUSINESS, CONVERSATION, conversationRow } from './support/social-fakes.js';

const principal = { id: ALICE } as never;
const request = { user: { id: ALICE, userType: 'consumer' }, geo: { country: 'DE' } } as never;
const params = { conversationId: CONVERSATION };

const SENT = {
  id: 'm1',
  conversationId: CONVERSATION,
  senderId: ALICE,
  kind: 'text',
  body: 'hi',
  attachmentIds: ['a1'],
  sentAt: '2026-01-01T00:00:00.000Z',
  editedAt: null,
  deletedAt: null,
};

function build() {
  const view = {
    conversation: conversationRow(),
    participants: [
      {
        userId: ALICE,
        role: 'member',
        lastReadAt: null,
        archivedAt: new Date('2026-02-01T00:00:00.000Z'),
        mutedUntil: new Date('2026-03-01T00:00:00.000Z'),
        leftAt: new Date('2026-04-01T00:00:00.000Z'),
      },
    ],
    self: {} as never,
    unreadCount: 0,
  };
  const conversations = {
    inbox: vi.fn(async (..._args: unknown[]) => [view]),
    view: vi.fn(async () => view),
    open: vi.fn(async (..._args: unknown[]) => view.conversation),
    setMuted: vi.fn(async (..._args: unknown[]) => {}),
  };
  const messages = {
    send: vi.fn(async (..._args: unknown[]) => SENT),
    page: vi.fn(async (..._args: unknown[]) => [SENT]),
  };
  const inbox = { initialStatus: vi.fn(async (..._args: unknown[]) => 'new') };

  return {
    conversations,
    messages,
    inbox,
    controller: new ConversationsController(
      conversations as never,
      messages as never,
      inbox as never,
    ),
  };
}

async function refusalOf(promise: Promise<unknown>): Promise<HttpException> {
  return (await promise.catch((thrown: unknown) => thrown)) as HttpException;
}

describe('sending an extra', () => {
  it('refuses a malformed extra as a 400 naming the field, before the service is asked', async () => {
    const { controller, messages } = build();

    const error = await refusalOf(
      controller.send(principal, request, params, { extra: { type: 'gif', gifId: 'no spaces!' } }),
    );

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({
      reason: 'invalid',
      fieldErrors: [expect.objectContaining({ field: 'extra.gifId' })],
    });
    expect(messages.send).not.toHaveBeenCalled();
  });

  it('refuses an extra sent together with attachments', async () => {
    const { controller, messages } = build();

    await expect(
      controller.send(principal, request, params, {
        extra: { type: 'gif', gifId: 'abc123' },
        attachmentIds: ['a1'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(messages.send).not.toHaveBeenCalled();
  });

  it('carries a catalogue question’s locale into the send context', async () => {
    const { controller, messages } = build();

    await controller.send(principal, request, params, {
      extra: { type: 'question', key: 'q.travel', locale: 'fr' },
    });

    expect(messages.send.mock.calls[0]?.[2]).toMatchObject({
      extra: { type: 'question', key: 'q.travel', locale: 'fr' },
    });
    expect(messages.send.mock.calls[0]?.[3]).toMatchObject({ locale: 'fr' });
  });

  it('adds no locale for a question without one, nor for any other extra', async () => {
    const { controller, messages } = build();

    await controller.send(principal, request, params, {
      extra: { type: 'question', text: 'Where next?' },
    });
    await controller.send(principal, request, params, { extra: { type: 'gif', gifId: 'abc' } });

    expect(messages.send.mock.calls[0]?.[3]).not.toHaveProperty('locale');
    expect(messages.send.mock.calls[1]?.[3]).not.toHaveProperty('locale');
  });

  it('answers with a copy of the attachment list, not the service’s own array', async () => {
    const { controller } = build();

    const sent = await controller.send(principal, request, params, { body: 'hi' });

    expect(sent.attachmentIds).toEqual(['a1']);
    expect(sent.attachmentIds).not.toBe(SENT.attachmentIds);
  });
});

describe('a message refusal the P67 and P71 work added', () => {
  const sendRefusedWith = async (rejection: Error) => {
    const { controller, messages } = build();
    messages.send.mockRejectedValueOnce(rejection);
    return refusalOf(controller.send(principal, request, params, { body: 'hi' }));
  };

  it('is a 403, not a 429, for a restricted sender', async () => {
    const error = await sendRefusedWith(new MessageRejectedError('restricted', 'restricted'));
    expect(error).toBeInstanceOf(ForbiddenException);
  });

  it('is a 403 carrying the owner’s closed reason for a locked chat', async () => {
    const error = await sendRefusedWith(
      new MessageRejectedError('locked', 'wait', undefined, 'first_move'),
    );

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.getResponse()).toMatchObject({ reason: 'locked', lock: 'first_move' });
  });

  it('says `lock: null` when the owning module could not answer', async () => {
    const error = await sendRefusedWith(new MessageRejectedError('locked', 'wait'));
    expect(error.getResponse()).toMatchObject({ reason: 'locked', lock: null });
  });

  it('is a 422 with the closed review code, and a block when none is named', async () => {
    const warn = await sendRefusedWith(
      new MessageRejectedError('review', 'sure?', undefined, undefined, 'warn'),
    );
    expect(warn).toBeInstanceOf(UnprocessableEntityException);
    expect(warn.getResponse()).toMatchObject({ reason: 'review_warn' });

    const unnamed = await sendRefusedWith(new MessageRejectedError('review', 'no'));
    expect(unnamed.getResponse()).toMatchObject({ reason: 'review_block' });
  });

  it('maps a chat extra refusal through `chatExtraHttpError`', async () => {
    const error = await sendRefusedWith(new ChatExtraRejectedError('no_such_gif', 'gone'));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({ reason: 'no_such_gif' });
  });

  it('passes an unknown failure through untranslated', async () => {
    const boom = new RangeError('bug');
    expect(await sendRefusedWith(boom)).toBe(boom);
  });
});

describe('chatExtraHttpError', () => {
  it.each([
    ['off', ForbiddenException, 'flag'],
    ['unavailable', ServiceUnavailableException, 'unavailable'],
    ['no_such_gif', BadRequestException, 'no_such_gif'],
    ['no_such_question', BadRequestException, 'no_such_question'],
    ['bad_voice_note', BadRequestException, 'bad_voice_note'],
    ['too_long', BadRequestException, 'too_long'],
  ] as const)('answers %s with the right status and reason', (reason, Expected, code) => {
    const error = chatExtraHttpError(new ChatExtraRejectedError(reason, 'no'));

    expect(error).toBeInstanceOf(Expected);
    expect(error.getResponse()).toMatchObject({ reason: code });
  });
});

describe('the wire shapes', () => {
  it('turns inbox cursors into dates and renders participant timestamps as ISO strings', async () => {
    const { controller, conversations } = build();

    const page = await controller.inboxList(principal, {
      limit: 5,
      before: '2026-05-01T00:00:00.000Z',
      includeArchived: true,
    });

    expect(conversations.inbox).toHaveBeenCalledWith(
      ALICE,
      { limit: 5, before: new Date('2026-05-01T00:00:00.000Z') },
      { includeArchived: true },
    );
    expect(page.items[0]?.lastMessageAt).toBeNull();
    expect(page.items[0]?.participants[0]).toMatchObject({
      lastReadAt: null,
      archivedAt: '2026-02-01T00:00:00.000Z',
      mutedUntil: '2026-03-01T00:00:00.000Z',
      leftAt: '2026-04-01T00:00:00.000Z',
    });
  });

  it('pages messages from an explicit cursor', async () => {
    const { controller, messages } = build();

    await controller.page(principal, params, { limit: 10, before: '2026-05-01T00:00:00.000Z' });

    expect(messages.page).toHaveBeenCalledWith(CONVERSATION, ALICE, {
      limit: 10,
      before: new Date('2026-05-01T00:00:00.000Z'),
    });
  });

  it('mutes until an explicit instant, and treats `null` as unmute', async () => {
    const { controller, conversations } = build();

    await controller.mute(principal, params, { until: '2026-06-01T00:00:00.000Z' });
    await controller.mute(principal, params, { until: null });

    expect(conversations.setMuted.mock.calls).toEqual([
      [CONVERSATION, ALICE, new Date('2026-06-01T00:00:00.000Z')],
      [CONVERSATION, ALICE, null],
    ]);
  });

  it('files a business thread with no opening message under an empty body', async () => {
    const { controller, inbox, messages } = build();

    await controller.open(principal, request, {
      kind: 'user_business',
      participantIds: [BOB],
      businessId: BUSINESS,
    });

    expect(inbox.initialStatus).toHaveBeenCalledWith(ALICE, '', expect.anything());
    expect(messages.send).not.toHaveBeenCalled();
  });

  it('sends an opening message that is only attachments', async () => {
    const { controller, messages } = build();

    await controller.open(principal, request, {
      kind: 'direct',
      participantIds: [BOB],
      attachmentIds: ['a1'],
    });

    expect(messages.send).toHaveBeenCalledWith(
      CONVERSATION,
      ALICE,
      { body: undefined, attachmentIds: ['a1'] },
      expect.anything(),
    );
  });
});
