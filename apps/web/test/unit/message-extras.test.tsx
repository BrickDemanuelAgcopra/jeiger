/**
 * P72's chat surface over P71's extras (`components/messaging/*`).
 *
 * - A GIF bubble draws the server's URL, and its still frame under
 *   `prefers-reduced-motion`, with GIPHY's attribution.
 * - A warning from Review Before You Send offers "Send anyway", which resends
 *   **the same attempt**: same words, same `clientToken`, now acknowledged.
 * - A locked match chat says why and disables the composer instead of letting
 *   somebody type into a send that would be refused.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, MessagePayload } from '@jeiger/contracts';

import messages from '../../messages/en.json';

const sendMessage = vi.fn();
vi.mock('@/actions/messaging.actions', () => ({
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));
vi.mock('@/components/messaging/use-chat-stream', () => ({
  useChatStream: () => ({ connected: true }),
}));

let reduced = false;
vi.mock('@/lib/client/use-reduced-motion', () => ({ useReducedMotion: () => reduced }));

const { ExtraContent } = await import('@/components/messaging/extra-bubble');
const { MessageThread, refusalText } = await import('@/components/messaging/message-thread');

const CONVERSATION = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const ME = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

function wrap(node: React.ReactNode): React.JSX.Element {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

const gif: MessagePayload = {
  type: 'gif',
  gif: {
    provider: 'giphy',
    id: 'abc123',
    title: 'A wave',
    url: 'https://media.giphy.com/media/abc123/giphy.gif',
    mp4Url: null,
    stillUrl: 'https://media.giphy.com/media/abc123/giphy_s.gif',
    width: 200,
    height: 150,
  },
};

beforeEach(() => {
  sendMessage.mockReset();
  reduced = false;
  // jsdom lays nothing out, so it has no `scrollIntoView`; the thread follows new messages with it.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('ExtraContent', () => {
  it('draws the animated GIF with attribution', () => {
    render(wrap(<ExtraContent payload={gif} mine={false} />));
    expect(screen.getByRole('img', { name: 'A wave' })).toHaveAttribute(
      'src',
      'https://media.giphy.com/media/abc123/giphy.gif',
    );
    expect(screen.getByText('Powered by GIPHY')).toBeInTheDocument();
  });

  it('draws the still frame under reduced motion', () => {
    reduced = true;
    render(wrap(<ExtraContent payload={gif} mine={false} />));
    expect(screen.getByRole('img', { name: 'A wave' })).toHaveAttribute(
      'src',
      'https://media.giphy.com/media/abc123/giphy_s.gif',
    );
  });

  it('offers the verification screen to the person asked, not to the asker', () => {
    const { unmount } = render(
      wrap(<ExtraContent payload={{ type: 'verification_request' }} mine={false} />),
    );
    expect(screen.getByRole('link', { name: 'Verify now' })).toHaveAttribute(
      'href',
      '/settings/verification',
    );
    unmount();
    render(wrap(<ExtraContent payload={{ type: 'verification_request' }} mine />));
    expect(screen.queryByRole('link', { name: 'Verify now' })).toBeNull();
  });
});

describe('refusalText', () => {
  it('uses the contracts’ sentences for the three review outcomes', () => {
    const base = { ok: false as const, message: 'server words', fieldErrors: [] };
    expect(refusalText({ ...base, code: 'review_require_edit' })).toMatch(
      /edit it before sending/u,
    );
    expect(refusalText({ ...base, code: 'review_block' })).toBe('This message cannot be sent.');
    expect(refusalText({ ...base, code: 'rate_limited' })).toBe('server words');
  });
});

describe('MessageThread', () => {
  const thread = (props: Partial<React.ComponentProps<typeof MessageThread>> = {}) =>
    wrap(
      <MessageThread
        conversationId={CONVERSATION}
        viewerId={ME}
        initial={[]}
        people={{}}
        csrf="csrf-token"
        {...props}
      />,
    );

  it('resends a warned message as the same attempt when the sender sends anyway', async () => {
    let n = 0;
    vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(
      () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    );
    sendMessage.mockResolvedValueOnce({
      ok: false,
      message: 'hurtful',
      fieldErrors: [],
      code: 'review_warn',
    });
    const sent: Message = {
      id: 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e',
      conversationId: CONVERSATION,
      senderId: ME,
      kind: 'text',
      body: 'You are late again',
      attachmentIds: [],
      sentAt: '2026-09-18T12:00:00.000Z',
      editedAt: null,
      deletedAt: null,
      payload: null,
    };
    sendMessage.mockResolvedValueOnce({ ok: true, data: sent });

    render(thread());
    fireEvent.change(screen.getByLabelText('Your message'), {
      target: { value: 'You are late again' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    // Generous waits: each step is a transition around an awaited action, and the
    // full parallel `pnpm test` run starves jsdom enough to miss the 1 s default.
    // The **test's own** timeout has to bound all three of them, which is what
    // the third argument below is for: at Vitest's 5 s default this test could
    // only ever pass by being fast, and it stopped being fast at P87b, when one
    // more module in the `@jeiger/contracts` barrel every web test imports
    // moved it across the line. Three 5 s waits plus a render is 20 s.
    const warning = await screen.findByTestId('review-warn', {}, { timeout: 5_000 });
    expect(warning).toHaveTextContent(/may come across as hurtful/u);
    // The button is `disabled={pending}` and the warning can render a tick
    // before the transition settles; a click then is dropped, and the wait
    // below ran out on every slow run. So press it only once it is enabled
    // (the flake in `pnpm test`, fixed at TASK-096).
    const sendAnyway = screen.getByRole('button', { name: 'Send anyway' });
    await waitFor(() => expect(sendAnyway).toBeEnabled(), { timeout: 5_000 });
    fireEvent.click(sendAnyway);

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    const first = sendMessage.mock.calls[0]?.[1] as FormData;
    const second = sendMessage.mock.calls[1]?.[1] as FormData;
    expect(first.get('reviewAcknowledged')).toBeNull();
    expect(second.get('reviewAcknowledged')).toBe('true');
    expect(second.get('clientToken')).toBe(first.get('clientToken'));
    expect(second.get('body')).toBe('You are late again');
    await waitFor(() => expect(screen.queryByTestId('review-warn')).toBeNull(), {
      timeout: 5_000,
    });
    expect(screen.getByText('You are late again')).toBeInTheDocument();
  }, 20_000);

  it('shows a locked match chat’s reason and disables the composer', () => {
    render(thread({ lock: 'Sam makes the first move.' }));
    expect(screen.getByTestId('chat-lock')).toHaveTextContent('Sam makes the first move.');
    expect(screen.getByLabelText('Your message')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });
});
