/**
 * P46 · TASK-046 — invitations (`CS-4`, `CS-5`, `NOT-2`; PDD §8.4, §12, §15).
 *
 * The real `NegotiationService`, `InvitationService`, `InvitationDispatcher`,
 * `InvitationContentService` and `InvitationRespondedListener` over the
 * cost-share fakes. What is proven here:
 *
 * - a send mints one 256-bit token per participant, stores only its SHA-256,
 *   and hands the plaintext to the dispatcher and nowhere else;
 * - the link's refusals, in order: forged → `not_found` (404), spent →
 *   `invitation_used` (409), expired → `invitation_expired` (410); a token bound
 *   to another participant is a 404;
 * - any answer — link or in-app — spends the link;
 * - a counter-proposal's field errors, and a valid one opening a round;
 * - the invitation, counter-proposal and decision copy render, with product
 *   image URLs in a Date Event's email and the link unescaped in the SMS;
 * - each answer tells the organizer through the right template.
 *
 * The database halves (unique hash index, CHECKs, the lock turning a
 * concurrent second use into a 409) are `test/integration/invitation.integration.test.ts`.
 */

import { createHash } from 'node:crypto';

import { BadRequestException, ConflictException, GoneException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InvitationTokenSchema,
  NOTIFICATION_TEMPLATES,
  type CostShareView,
  type DomainEventEnvelope,
  type MediaView,
} from '@jeiger/contracts';

import { ProductRejectedError } from '../../../src/modules/business/products/product.service.js';
import { IS_PUBLIC_KEY } from '../../../src/common/decorators/public.decorator.js';
import { REQUIRES_IDEMPOTENCY_KEY } from '../../../src/infra/idempotency/idempotency.decorator.js';
import { CostShareController } from '../../../src/modules/costshare/cost-share.controller.js';
import {
  CostShareRejectedError,
  translateCostShareError,
} from '../../../src/modules/costshare/costshare-errors.js';
import {
  formatMinor,
  InvitationContentService,
  publicImageUrl,
  tableLines,
} from '../../../src/modules/costshare/invitations/invitation-content.service.js';
import {
  InvitationDispatcher,
  type IssuedInvitation,
} from '../../../src/modules/costshare/invitations/invitation-dispatcher.service.js';
import { InvitationRespondedListener } from '../../../src/modules/costshare/invitations/invitation-responded.listener.js';
import {
  formFor,
  InvitationService,
} from '../../../src/modules/costshare/invitations/invitation.service.js';
import {
  buildInviteUrl,
  hashInvitationToken,
  mintInvitationToken,
} from '../../../src/modules/costshare/invitations/invitation-token.js';
import { InvitationsController } from '../../../src/modules/costshare/invitations/invitations.controller.js';
import { MyInvitationController } from '../../../src/modules/costshare/invitations/my-invitation.controller.js';
import { buildRenderValues } from '../../../src/modules/notification/pipeline/render-context.js';
import { renderBody } from '../../../src/modules/notification/pipeline/renderer.js';
import { INVITATION_COPY } from '../../../src/modules/notification/seed/invitation-copy.js';
import { RPS_COPY } from '../../../src/modules/notification/seed/rps-copy.js';
import {
  ACTOR,
  CAKE,
  EVENT,
  GUEST_USER,
  harness,
  OUTSIDER,
  PARTICIPANT_A,
  PARTICIPANT_B,
  participant,
  snapshot,
  VENUE,
  WINE,
  type Harness,
} from './support/costshare-fakes.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');
const HOUR = 3_600_000;
const CDN = 'https://cdn.jeiger.com/media/wine/medium.webp';
const WEB = 'https://jeiger.com';
const BAR = 'dddddddd-0000-4000-8000-00000000d0ff';

function mediaView(variants: MediaView['variants']): MediaView {
  return { variants } as MediaView;
}

interface World {
  readonly h: Harness;
  readonly invitations: InvitationService;
  readonly dispatcher: InvitationDispatcher;
  readonly content: InvitationContentService;
  readonly notifications: { trigger: ReturnType<typeof vi.fn> };
  readonly media: { cardsFor: ReturnType<typeof vi.fn> };
  readonly venues: Map<string, { id: string; name: string; bookable: boolean }>;
}

function world(): World {
  const h = harness();
  h.config['notification.web_base_url'] = WEB;
  const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) };
  const names = { displayNamesOf: vi.fn(async () => new Map([[ACTOR.userId, 'Olivia']])) };
  const media = {
    cardsFor: vi.fn(
      async () => new Map([['m-wine', mediaView({ medium: { url: CDN } as never })]]),
    ),
  };
  const products = {
    getPublic: async (id: string) => {
      if (id === WINE) {
        return { id, name: 'Riesling', priceMinor: '4000', currency: 'EUR', images: ['m-wine'] };
      }
      throw new ProductRejectedError('not_found', 'No such product.');
    },
  };
  const venues = new Map([
    [VENUE, { id: VENUE, name: 'Weinbar', bookable: true }],
    [BAR, { id: BAR, name: 'Closed bar', bookable: false }],
  ]);
  const venueService = { bookingProfile: async (id: string) => venues.get(id) };
  const configStore = { get: vi.fn(async (key: string) => h.config[key]) };

  const content = new InvitationContentService(
    h.port,
    names as never,
    media as never,
    products as never,
    venueService as never,
  );
  const dispatcher = new InvitationDispatcher(
    h.port,
    content,
    configStore as never,
    notifications as never,
  );
  const invitations = new InvitationService(
    h.port,
    h.service,
    content,
    h.store as never,
    configStore as never,
    venueService as never,
  );
  return { h, invitations, dispatcher, content, notifications, media, venues };
}

let w: World;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  w = world();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Send the event and answer the plaintext tokens the dispatcher was given. */
async function send(
  participants = [participant(PARTICIPANT_A), participant(PARTICIPANT_B)],
  scheme: 'EQUAL' | 'RPS_CHALLENGE' = 'EQUAL',
  type: 'meetup' | 'date' = 'meetup',
): Promise<Map<string, string>> {
  w.h.port.seed(snapshot({ type, participants }));
  await w.h.service.setTerms(ACTOR, EVENT, { eventType: type, scheme });
  await w.h.service.send(ACTOR, EVENT, { eventType: type });
  const issued = w.h.dispatcher.dispatch.mock.calls.at(-1)?.[2] as IssuedInvitation[];
  return new Map(issued.map((invitation) => [invitation.participantId, invitation.token]));
}

async function reason(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof CostShareRejectedError) return error.reason;
    throw error;
  }
  return 'resolved';
}

const CONTEXT = { region: 'DE' };

function envelope(payload: Record<string, unknown>, id = 'env-1'): DomainEventEnvelope {
  return {
    id,
    name: 'event.participant.responded',
    subject: { type: 'event', id: EVENT },
    payload: { eventId: EVENT, ...payload },
  } as DomainEventEnvelope;
}

/** What a translated refusal became. */
async function caught(error: CostShareRejectedError): Promise<unknown> {
  try {
    await translateCostShareError(async () => {
      throw error;
    });
  } catch (thrown) {
    return thrown;
  }
  return undefined;
}

/*
 * ------------------------------------------------------------------- tokens
 */

describe('the token (PDD §8.4, §15)', () => {
  it('is 32 random bytes as 43 base64url characters, and only its SHA-256 is kept', () => {
    const minted = mintInvitationToken();
    expect(InvitationTokenSchema.safeParse(minted.token).success).toBe(true);
    expect(Buffer.from(minted.token, 'base64url')).toHaveLength(32);
    expect(minted.hash).toBe(createHash('sha256').update(minted.token).digest('hex'));
    expect(minted.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(hashInvitationToken(minted.token)).toBe(minted.hash);
    expect(new Set(Array.from({ length: 200 }, () => mintInvitationToken().token)).size).toBe(200);
  });

  it('builds https://jeiger.com/i/{eventId}?t={token} and nothing else', () => {
    const { token } = mintInvitationToken();
    expect(buildInviteUrl(WEB, EVENT, token)).toBe(`${WEB}/i/${EVENT}?t=${token}`);
    expect(buildInviteUrl(`${WEB}/`, EVENT, token)).toBe(`${WEB}/i/${EVENT}?t=${token}`);
    expect(() => buildInviteUrl(WEB, '../admin', token)).toThrow(TypeError);
    expect(() => buildInviteUrl(WEB, EVENT, 'x"><script>')).toThrow(TypeError);
    expect(() => buildInviteUrl('javascript:alert(1)//', EVENT, token)).toThrow(TypeError);
  });
});

/*
 * --------------------------------------------------------------------- send
 */

describe('send mints one link per participant (CS-5)', () => {
  it('stores each participant’s hash in the send transaction and gives the plaintext only to the dispatcher', async () => {
    const tokens = await send();

    expect([...tokens.keys()]).toEqual([PARTICIPANT_A, PARTICIPANT_B]);
    for (const [participantId, token] of tokens) {
      expect(w.h.port.tokenHashes.get(participantId)).toBe(hashInvitationToken(token));
    }
    const event = w.h.port.get();
    expect(event.state).toBe('Sent');
    expect(
      event.participants.every((row) => row.hasInviteToken && row.inviteTokenUsedAt === null),
    ).toBe(true);
    // The snapshot never carries a hash or a token.
    const serialised = JSON.stringify(event);
    for (const token of tokens.values()) {
      expect(serialised).not.toContain(token);
      expect(serialised).not.toContain(hashInvitationToken(token));
    }
    // The domain event neither.
    expect(JSON.stringify(w.h.bus.publish.mock.calls)).not.toMatch(/[A-Za-z0-9_-]{43}/u);
  });

  it('does not invite the organizer’s own row', async () => {
    const tokens = await send([
      participant(PARTICIPANT_A),
      participant(PARTICIPANT_B, { userId: ACTOR.userId }),
    ]);
    expect([...tokens.keys()]).toEqual([PARTICIPANT_A]);
  });

  it('mints nothing when the send is refused', async () => {
    w.h.port.seed(snapshot({ status: 'draft' }));
    await w.h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
    expect(await reason(() => w.h.service.send(ACTOR, EVENT, { eventType: 'meetup' }))).toBe(
      'illegal_transition',
    );
    expect(w.h.port.tokenHashes.size).toBe(0);
    expect(w.h.dispatcher.dispatch).not.toHaveBeenCalled();
  });
});

/*
 * --------------------------------------------------------------- dispatcher
 */

describe('InvitationDispatcher (CS-4, NOT-2)', () => {
  it('sends new.event_invitation to each participant by email and SMS, with the table and a Date Event’s pictures', async () => {
    const minted = mintInvitationToken();
    w.h.port.seed(snapshot({ type: 'date', state: 'Sent', venueBusinessId: VENUE }));
    w.h.port.contacts.set(PARTICIPANT_A, {
      participantId: PARTICIPANT_A,
      userId: GUEST_USER,
      name: 'Ana',
      email: 'ana@example.org',
      phone: '+491701234567',
    });
    const view: CostShareView = {
      eventId: EVENT,
      eventType: 'date',
      state: 'Sent',
      scheme: 'FIFTY_FIFTY',
      estimate: {
        currency: 'EUR',
        computedMinor: 4000,
        complete: true,
        overrideMinor: null,
        otherCostMinor: null,
        effectiveMinor: 4000,
        lines: [],
      },
      rows: [
        {
          party: 'organizer',
          name: 'Organizer',
          role: 'organizer',
          status: null,
          pct: 50,
          amountMinor: 2000,
        },
        {
          party: PARTICIPANT_A,
          name: 'Ana',
          role: 'participant',
          status: 'Invited',
          pct: 50,
          amountMinor: 2000,
        },
      ],
      errors: [],
      inviteExpiresAt: new Date(NOW.getTime() + 72 * HOUR).toISOString(),
      maxRounds: 3,
      pctSteps: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      plannedHeadcount: null,
    };

    const sent = await w.dispatcher.dispatch(w.h.port.get(), view, [
      { participantId: PARTICIPANT_A, ...minted },
    ]);

    expect(sent).toBe(1);
    const trigger = w.notifications.trigger.mock.calls[0]?.[0];
    expect(trigger).toMatchObject({
      templateKey: 'new.event_invitation',
      recipients: [
        {
          userId: GUEST_USER,
          email: 'ana@example.org',
          phone: '+491701234567',
          displayName: 'Ana',
        },
      ],
      idempotencyKey: `event:${EVENT}:invitation:${PARTICIPANT_A}:${minted.hash.slice(0, 16)}`,
      variables: {
        eventId: EVENT,
        eventTitle: 'Wine night',
        organizerName: 'Olivia',
        venueName: 'Weinbar',
        estimateText: 'Estimated cost: €40.00.',
        rows: [
          { name: 'Organizer', pctText: '50%', amountText: '€20.00' },
          { name: 'Ana', pctText: '50%', amountText: '€20.00' },
        ],
        products: [{ name: 'Riesling', priceText: '€40.00', imageUrl: CDN }],
        inviteUrl: `${WEB}/i/${EVENT}?t=${minted.token}`,
      },
    });
  });

  it('sends new.rps_challenge in place of the invitation under the RPS Challenge (P61, q347)', async () => {
    const minted = mintInvitationToken();
    w.h.port.seed(snapshot({ type: 'date', state: 'Sent', venueBusinessId: VENUE }));
    w.h.port.contacts.set(PARTICIPANT_A, {
      participantId: PARTICIPANT_A,
      userId: GUEST_USER,
      name: 'Ana',
      email: 'ana@example.org',
      phone: '+491701234567',
    });
    const view = {
      scheme: 'RPS_CHALLENGE',
      estimate: { currency: 'EUR', effectiveMinor: 0 },
      rows: [],
      inviteExpiresAt: new Date(NOW.getTime() + 72 * HOUR).toISOString(),
    };

    expect(
      await w.dispatcher.dispatch(w.h.port.get(), view as never, [
        { participantId: PARTICIPANT_A, ...minted },
      ]),
    ).toBe(1);
    expect(w.notifications.trigger).toHaveBeenCalledTimes(1);
    const trigger = w.notifications.trigger.mock.calls[0]?.[0];
    expect(trigger).toMatchObject({
      templateKey: 'new.rps_challenge',
      recipients: [{ userId: GUEST_USER, email: 'ana@example.org', phone: '+491701234567' }],
      variables: {
        eventId: EVENT,
        eventTitle: 'Wine night',
        challengerName: 'Olivia',
        venueName: 'Weinbar',
        products: [{ name: 'Riesling', priceText: '€40.00', imageUrl: CDN }],
        inviteUrl: `${WEB}/i/${EVENT}?t=${minted.token}`,
      },
    });
    // Every variable the catalogue declares is supplied, or the engine refuses the send.
    const declared = NOTIFICATION_TEMPLATES.find((entry) => entry.key === 'new.rps_challenge');
    for (const name of declared?.variables ?? []) {
      expect(trigger.variables[name], name).toBeDefined();
    }
  });

  it('shows no products on a Meetup Event, and says the game decides under RPS', async () => {
    w.h.port.seed(snapshot({ type: 'meetup', state: 'Sent' }));
    const minted = mintInvitationToken();
    await w.dispatcher.dispatch(
      w.h.port.get(),
      {
        scheme: 'RPS_CHALLENGE',
        estimate: { currency: 'EUR', effectiveMinor: 0 },
        rows: [],
        inviteExpiresAt: null,
      } as never,
      [{ participantId: PARTICIPANT_A, ...minted }],
    );
    const variables = w.notifications.trigger.mock.calls[0]?.[0].variables;
    expect(variables.products).toEqual([]);
    expect(variables.estimateText).toContain('Rock-Paper-Scissors');
    expect(w.media.cardsFor).not.toHaveBeenCalled();
  });

  // TASK-172 · `EVT-15`: the event's style colours reach the invitation's banner.
  it('passes the event’s Invitation Style colours to the invitation, and empties when none', async () => {
    const view = {
      scheme: 'EQUAL',
      estimate: { currency: 'EUR', effectiveMinor: 4000 },
      rows: [],
      inviteExpiresAt: null,
    } as never;
    const styled = (colours: unknown) =>
      new InvitationDispatcher(
        w.h.port,
        new InvitationContentService(
          w.h.port,
          { displayNamesOf: async () => new Map() } as never,
          w.media as never,
          {} as never,
          { bookingProfile: async () => undefined } as never,
          { coloursFor: async () => colours } as never,
        ),
        { get: async () => WEB } as never,
        w.notifications as never,
      );
    w.h.port.seed(snapshot({ type: 'meetup', state: 'Sent' }));

    await styled({ background: '#1e1b4b', foreground: '#ffffff', accent: '#a5b4fc' }).dispatch(
      w.h.port.get(),
      view,
      [{ participantId: PARTICIPANT_A, ...mintInvitationToken() }],
    );
    expect(w.notifications.trigger.mock.calls.at(-1)?.[0].variables).toMatchObject({
      styleBackground: '#1e1b4b',
      styleForeground: '#ffffff',
    });

    const before = w.notifications.trigger.mock.calls.length;
    await styled(null).dispatch(w.h.port.get(), view, [
      { participantId: PARTICIPANT_A, ...mintInvitationToken() },
    ]);
    expect(w.notifications.trigger.mock.calls.length).toBe(before + 1);
    expect(w.notifications.trigger.mock.calls.at(-1)?.[0].variables).toMatchObject({
      styleBackground: '',
      styleForeground: '',
    });
  });

  it('gives the RPS challenge no style variables (its own template)', async () => {
    w.h.port.seed(snapshot({ type: 'meetup', state: 'Sent' }));
    await w.dispatcher.dispatch(
      w.h.port.get(),
      {
        scheme: 'RPS_CHALLENGE',
        estimate: { currency: 'EUR', effectiveMinor: 0 },
        rows: [],
        inviteExpiresAt: null,
      } as never,
      [{ participantId: PARTICIPANT_A, ...mintInvitationToken() }],
    );
    expect(w.notifications.trigger.mock.calls[0]?.[0].variables).not.toHaveProperty(
      'styleBackground',
    );
  });

  it('logs and carries on when one enqueue fails, and never throws', async () => {
    w.h.port.seed(
      snapshot({
        state: 'Sent',
        participants: [participant(PARTICIPANT_A), participant(PARTICIPANT_B)],
      }),
    );
    w.notifications.trigger.mockRejectedValueOnce(new Error('redis down'));
    const view = {
      scheme: 'EQUAL',
      estimate: { currency: 'EUR', effectiveMinor: 0 },
      rows: [],
      inviteExpiresAt: null,
    };
    const sent = await w.dispatcher.dispatch(w.h.port.get(), view as never, [
      { participantId: PARTICIPANT_A, ...mintInvitationToken() },
      { participantId: PARTICIPANT_B, ...mintInvitationToken() },
    ]);
    expect(sent).toBe(1);

    w.h.config['notification.web_base_url'] = 'not a url';
    await expect(
      w.dispatcher.dispatch(w.h.port.get(), view as never, [
        { participantId: PARTICIPANT_A, ...mintInvitationToken() },
      ]),
    ).resolves.toBe(0);
    await expect(w.dispatcher.dispatch(w.h.port.get(), view as never, [])).resolves.toBe(0);
  });

  it('keeps a Date Event invitation going when pictures cannot be resolved, and never uses a signed URL', async () => {
    w.media.cardsFor.mockRejectedValueOnce(new Error('storage down'));
    w.h.port.seed(snapshot({ type: 'date', themeProductIds: [WINE, CAKE] }));
    const content = await w.content.gather(w.h.port.get());
    expect(content.products).toEqual([
      { id: WINE, name: 'Riesling', priceMinor: 4000, currency: 'EUR', imageUrl: null },
    ]);

    expect(publicImageUrl(undefined)).toBeNull();
    expect(
      publicImageUrl(
        mediaView({ medium: { signedUrl: 'https://s3/x?X-Amz-Signature=1' } as never }),
      ),
    ).toBeNull();
    expect(
      publicImageUrl(
        mediaView({
          large: { url: 'https://cdn/l' } as never,
          small: { url: 'https://cdn/s' } as never,
        }),
      ),
    ).toBe('https://cdn/s');
    // TASK-117m (q633): an email has no cover, so a sensitive picture is left
    // out even when it has a public URL, and the product goes without one.
    expect(
      publicImageUrl({
        ...mediaView({ small: { url: 'https://cdn/s' } as never }),
        sensitive: true,
      }),
    ).toBeNull();
  });
});

describe('formatting', () => {
  it('formats minor units exactly, per currency exponent', () => {
    expect(formatMinor(1250, 'EUR')).toBe('€12.50');
    expect(formatMinor(5, 'USD')).toBe('$0.05');
    expect(formatMinor(1500, 'JPY')).toBe('¥1,500');
    expect(formatMinor(-1250, 'EUR')).toBe('-€12.50');
    expect(formatMinor(123_456_789_01, 'EUR')).toBe('€123,456,789.01');
  });

  it('prints a deferred share as the game’s', () => {
    expect(
      tableLines(
        [
          {
            party: 'organizer',
            name: 'O',
            role: 'organizer',
            status: null,
            pct: null,
            amountMinor: null,
          },
        ],
        'EUR',
      ),
    ).toEqual([{ name: 'O', pctText: 'Decided by the game', amountText: '—' }]);
  });
});

/*
 * --------------------------------------------------------------------- copy
 */

describe('the invitation copy renders (NOT-2)', () => {
  const engine = {
    siteName: 'JEIGER',
    deepLink: `${WEB}/events/${EVENT}/invitation`,
    deepLinkApp: `jeiger://events/${EVENT}/invitation`,
    unsubscribeUrl: '',
    displayName: 'there',
    subject: 'Olivia invited you to Wine night',
  };
  const token = 'Zr9vQ1m2Xk7bT0pL4wN8sH3cF6yJ5dA2eG1uR0iO9qK';
  const inviteUrl = `${WEB}/i/${EVENT}?t=${token}`;
  const variables = {
    eventId: EVENT,
    eventTitle: 'Wine night',
    organizerName: 'Olivia',
    startsAt: '2026-10-02T19:00:00.000Z',
    venueName: 'Weinbar',
    estimateText: 'Estimated cost: €40.00.',
    rows: [{ name: 'Ana', pctText: '50%', amountText: '€20.00' }],
    products: [
      { name: 'Riesling', priceText: '€40.00', imageUrl: CDN },
      { name: 'Cake', priceText: '', imageUrl: '' },
    ],
    inviteUrl,
    expiresAt: '2026-09-23T12:00:00.000Z',
  };

  async function render(key: string, channel: string, values: Record<string, unknown>) {
    const copy = INVITATION_COPY[key]?.[channel];
    if (copy === undefined) throw new Error(`${key}/${channel}`);
    return renderBody(
      `${key}:${channel}:test`,
      copy.body,
      buildRenderValues(values, engine, {}),
      channel,
    );
  }

  it('puts the product image URLs, the table and the link in a Date Event’s email', async () => {
    const email = await render('new.event_invitation', 'email', variables);
    expect(email.isHtml).toBe(true);
    expect(email.body).toContain(`src="${CDN}"`);
    expect(email.body.match(/<img/gu)?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(email.body).not.toContain('src=""');
    expect(email.body).toContain('Riesling');
    expect(email.body).toContain('€20.00');
    expect(email.body).toContain(`href="${inviteUrl}"`);
    expect(email.body).not.toContain('{{');
  });

  // TASK-172 · `EVT-15`: the Invitation Style banner (q1272).
  it('opens the email with a banner in the event’s style, and only when it has one', async () => {
    const styled = await render('new.event_invitation', 'email', {
      ...variables,
      styleBackground: '#1e1b4b',
      styleForeground: '#ffffff',
    });
    expect(styled.body).toMatch(/background(?:-color)?:\s*#1e1b4b/u);
    expect(styled.body).toMatch(/color:\s*#ffffff/u);
    expect(styled.body).not.toContain('{{');

    const unstyled = await render('new.event_invitation', 'email', {
      ...variables,
      styleBackground: '',
      styleForeground: '',
    });
    expect(unstyled.body).not.toContain('#1e1b4b');
    expect(unstyled.body).not.toMatch(/font-size:\s*22px/u);
    // The release before this one sends neither variable; the guard renders without them.
    const previous = await render('new.event_invitation', 'email', variables);
    expect(previous.body).not.toMatch(/font-size:\s*22px/u);
  });

  it('carries the link unescaped in the SMS, and no token in push or inbox', async () => {
    const sms = await render('new.event_invitation', 'sms', variables);
    expect(sms.body).toContain(inviteUrl);
    expect(sms.body).not.toContain('&#x3D;');

    for (const channel of ['push', 'inbox']) {
      const copy = INVITATION_COPY['new.event_invitation']?.[channel];
      expect(copy?.deepLinkTpl).toBe('/events/{{eventId}}/invitation');
      // oxlint-disable-next-line no-await-in-loop
      expect((await render('new.event_invitation', channel, variables)).body).not.toContain(token);
    }
  });

  it('renders the counter-proposal and the decision for the organizer', async () => {
    const counter = await render('new.event_counter_proposal', 'email', {
      eventId: EVENT,
      eventTitle: 'Wine night',
      participantName: 'Ana',
      proposal: 'Round 1: a 40% share.',
    });
    expect(counter.body).toContain('Round 1: a 40% share.');
    const decision = await render('new.event_decision', 'push', {
      eventId: EVENT,
      eventTitle: 'Wine night',
      actorName: 'Ana',
      decision: 'accepted the invitation',
      stateText: 'Everyone is in: the event is confirmed.',
    });
    expect(decision.body).toContain('Everyone is in');
  });

  it('renders the challenge with the time, venue, pictures and the raw link, and no token outside email and SMS (P61)', async () => {
    const challenge = { ...variables, challengerName: 'Olivia' };
    const renderRps = async (channel: string) => {
      const copy = RPS_COPY['new.rps_challenge']?.[channel];
      if (copy === undefined) throw new Error(channel);
      return renderBody(
        `new.rps_challenge:${channel}:test`,
        copy.body,
        buildRenderValues(challenge, engine, {}),
        channel,
      );
    };

    const email = await renderRps('email');
    expect(email.body).toContain(`src="${CDN}"`);
    expect(email.body).toContain('Riesling');
    expect(email.body).toContain('Weinbar');
    expect(email.body).toContain('2026-10-02T19:00:00.000Z');
    expect(email.body).toContain(`href="${inviteUrl}"`);
    expect(email.body).not.toContain('{{');
    expect((await renderRps('sms')).body).toContain(inviteUrl);
    for (const channel of ['push', 'inbox']) {
      expect(RPS_COPY['new.rps_challenge']?.[channel]?.deepLinkTpl).toBe(
        '/events/{{eventId}}/invitation',
      );
      // oxlint-disable-next-line no-await-in-loop
      expect((await renderRps(channel)).body).not.toContain(token);
    }
  });
});

/*
 * ------------------------------------------------------------ by link: reads
 */

describe('GET /i/:eventId?t= — the link’s refusals (CS-5, PDD §15)', () => {
  it('answers the summary, the table and the form for a live link', async () => {
    const tokens = await send([participant(PARTICIPANT_A)], 'EQUAL', 'meetup');
    const view = await w.invitations.viewByToken(EVENT, tokens.get(PARTICIPANT_A)!, CONTEXT);
    expect(view).toMatchObject({
      eventId: EVENT,
      participantId: PARTICIPANT_A,
      participantStatus: 'Invited',
      state: 'Sent',
      title: 'Wine night',
      organizerName: 'Olivia',
      scheme: 'EQUAL',
      products: [],
      expiresAt: new Date(NOW.getTime() + 72 * HOUR).toISOString(),
      form: {
        actions: ['approve', 'reject', 'counter'],
        counter: {
          pctSteps: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
          startsAt: true,
          venueId: true,
        },
      },
    });
    expect(view.rows.map((row) => row.pct)).toEqual([50, 50]);
  });

  it('is a 404 for a forged, malformed or other event’s token', async () => {
    const tokens = await send();
    expect(
      await reason(() => w.invitations.viewByToken(EVENT, mintInvitationToken().token, CONTEXT)),
    ).toBe('not_found');
    expect(await reason(() => w.invitations.viewByToken(EVENT, 'short', CONTEXT))).toBe(
      'not_found',
    );
    expect(
      await reason(() =>
        w.invitations.viewByToken(
          'eeeeeeee-0000-4000-8000-0000000000ff',
          tokens.get(PARTICIPANT_A)!,
          CONTEXT,
        ),
      ),
    ).toBe('not_found');
  });

  it('is a 409 once the link is spent, and a 410 once it has expired', async () => {
    const tokens = await send();
    await w.invitations.respondByToken(
      EVENT,
      { action: 'approve', participantId: PARTICIPANT_A, token: tokens.get(PARTICIPANT_A)! },
      CONTEXT,
    );
    expect(
      await reason(() => w.invitations.viewByToken(EVENT, tokens.get(PARTICIPANT_A)!, CONTEXT)),
    ).toBe('invitation_used');

    vi.setSystemTime(new Date(NOW.getTime() + 72 * HOUR));
    expect(
      await reason(() => w.invitations.viewByToken(EVENT, tokens.get(PARTICIPANT_B)!, CONTEXT)),
    ).toBe('invitation_expired');
  });
});

/*
 * ----------------------------------------------------------- by link: answers
 */

describe('POST /i/:eventId/respond — bound to token and participant (CS-5)', () => {
  it('moves the state machine: first accept → PartiallyAccepted, all accept → Confirmed', async () => {
    const tokens = await send();
    const first = await w.invitations.respondByToken(
      EVENT,
      { action: 'approve', participantId: PARTICIPANT_A, token: tokens.get(PARTICIPANT_A)! },
      CONTEXT,
    );
    expect(first).toEqual({
      eventId: EVENT,
      participantId: PARTICIPANT_A,
      participantStatus: 'Accepted',
      state: 'PartiallyAccepted',
      roundId: null,
    });
    const second = await w.invitations.respondByToken(
      EVENT,
      { action: 'approve', participantId: PARTICIPANT_B, token: tokens.get(PARTICIPANT_B)! },
      CONTEXT,
    );
    expect(second.state).toBe('Confirmed');
    expect(
      w.h.port
        .get()
        .participants.every((row) => row.inviteTokenUsedAt?.getTime() === NOW.getTime()),
    ).toBe(true);
  });

  it('cancels when all reject', async () => {
    const tokens = await send();
    for (const id of [PARTICIPANT_A, PARTICIPANT_B]) {
      // oxlint-disable-next-line no-await-in-loop
      await w.invitations.respondByToken(
        EVENT,
        { action: 'reject', participantId: id, token: tokens.get(id)! },
        CONTEXT,
      );
    }
    expect(w.h.port.get().state).toBe('Cancelled');
  });

  it('refuses a reused link with invitation_used, even for a different answer', async () => {
    const tokens = await send();
    const token = tokens.get(PARTICIPANT_A)!;
    await w.invitations.respondByToken(
      EVENT,
      { action: 'reject', participantId: PARTICIPANT_A, token },
      CONTEXT,
    );
    expect(
      await reason(() =>
        w.invitations.respondByToken(
          EVENT,
          { action: 'approve', participantId: PARTICIPANT_A, token },
          CONTEXT,
        ),
      ),
    ).toBe('invitation_used');
    expect(
      await reason(() =>
        w.invitations.respondByToken(
          EVENT,
          { action: 'counter', participantId: PARTICIPANT_A, token, pct: 12 },
          CONTEXT,
        ),
      ),
    ).toBe('invitation_used');
  });

  it('re-checks the spent link under the lock — the second of two racing uses is refused', async () => {
    const tokens = await send();
    const token = tokens.get(PARTICIPANT_A)!;
    // The second request passed the early check before the first committed.
    const stale = w.h.port.get();
    await w.invitations.respondByToken(
      EVENT,
      { action: 'approve', participantId: PARTICIPANT_A, token },
      CONTEXT,
    );
    const committed = w.h.port.get();
    w.h.port.seed(stale);
    w.h.port.onLock = () => {
      w.h.port.seed(committed);
      w.h.port.onLock = undefined;
    };
    expect(
      await reason(() =>
        w.h.service.respond(
          PARTICIPANT_A,
          { action: 'approve' },
          { tokenHash: hashInvitationToken(token) },
        ),
      ),
    ).toBe('invitation_used');
  });

  it('refuses an expired link with invitation_expired and moves nothing', async () => {
    const tokens = await send();
    vi.setSystemTime(new Date(NOW.getTime() + 72 * HOUR + 1));
    expect(
      await reason(() =>
        w.invitations.respondByToken(
          EVENT,
          { action: 'approve', participantId: PARTICIPANT_A, token: tokens.get(PARTICIPANT_A)! },
          CONTEXT,
        ),
      ),
    ).toBe('invitation_expired');
    expect(w.h.port.get().participants[0]?.status).toBe('Invited');
  });

  it('is a 404 when the token belongs to somebody else, or was forged', async () => {
    const tokens = await send();
    expect(
      await reason(() =>
        w.invitations.respondByToken(
          EVENT,
          { action: 'approve', participantId: PARTICIPANT_B, token: tokens.get(PARTICIPANT_A)! },
          CONTEXT,
        ),
      ),
    ).toBe('not_found');
    expect(
      await reason(() =>
        w.invitations.respondByToken(
          EVENT,
          { action: 'approve', participantId: PARTICIPANT_A, token: mintInvitationToken().token },
          CONTEXT,
        ),
      ),
    ).toBe('not_found');
    expect(w.h.port.get().participants.map((row) => row.status)).toEqual(['Invited', 'Invited']);
  });
});

/*
 * --------------------------------------------------------- counter-proposals
 */

describe('a counter-proposal (CS-5: new %, date, venue)', () => {
  async function counterErrors(
    body: Record<string, unknown>,
    scheme: 'EQUAL' | 'RPS_CHALLENGE' = 'EQUAL',
  ) {
    const tokens =
      scheme === 'RPS_CHALLENGE'
        ? await send([participant(PARTICIPANT_A, { userId: GUEST_USER })], 'RPS_CHALLENGE', 'date')
        : await send();
    try {
      await w.invitations.respondByToken(
        EVENT,
        {
          action: 'counter',
          participantId: PARTICIPANT_A,
          token: tokens.get(PARTICIPANT_A)!,
          ...body,
        },
        CONTEXT,
      );
    } catch (error) {
      if (error instanceof CostShareRejectedError && error.reason === 'invalid') {
        return (error.details?.errors ?? []).map((entry) => `${entry.field}:${entry.code}`);
      }
      throw error;
    }
    return [];
  }

  it('refuses an empty proposal, a percentage off the steps, a past time and an unbookable venue', async () => {
    expect(await counterErrors({})).toEqual(['counter:empty_proposal']);
    w = world();
    expect(
      await counterErrors({
        pct: 35,
        startsAt: new Date(NOW.getTime() - HOUR).toISOString(),
        venueId: BAR,
      }),
    ).toEqual(['pct:not_in_steps', 'startsAt:not_in_future', 'venueId:venue_unavailable']);
    w = world();
    expect(await counterErrors({ venueId: 'dddddddd-0000-4000-8000-00000000dfff' })).toEqual([
      'venueId:venue_unavailable',
    ]);
    expect(w.h.store.rounds).toEqual([]);
    expect(w.h.port.get().participants[0]?.inviteTokenUsedAt).toBeNull();
  });

  it('refuses a percentage under the RPS Challenge, which takes no cost input', async () => {
    expect(await counterErrors({ pct: 50 }, 'RPS_CHALLENGE')).toEqual(['pct:unexpected_input']);
  });

  it('opens round 1, moves the participant to CounterProposed and spends the link', async () => {
    const tokens = await send();
    const startsAt = new Date(NOW.getTime() + 96 * HOUR).toISOString();
    const result = await w.invitations.respondByToken(
      EVENT,
      {
        action: 'counter',
        participantId: PARTICIPANT_A,
        token: tokens.get(PARTICIPANT_A)!,
        pct: 40,
        startsAt,
        venueId: VENUE,
      },
      CONTEXT,
    );

    expect(result).toMatchObject({ participantStatus: 'CounterProposed', state: 'Sent' });
    expect(result.roundId).toBe(w.h.store.rounds[0]?.id);
    expect(w.h.store.rounds[0]).toMatchObject({
      eventId: EVENT,
      participantId: PARTICIPANT_A,
      roundNo: 1,
      kind: 'counter',
      status: 'pending',
      proposedPct: 40,
      proposedStartsAt: new Date(startsAt),
      proposedVenueId: VENUE,
    });
    expect(w.h.port.get().participants[0]).toMatchObject({
      status: 'CounterProposed',
      inviteTokenUsedAt: NOW,
    });
    expect(w.h.store.transitions.at(-1)).toMatchObject({
      subject: 'participant',
      fromState: 'Invited',
      toState: 'CounterProposed',
      trigger: 'counter',
    });
  });

  it('offers no counter once the rounds are used up, and refuses one', async () => {
    const event = snapshot({
      state: 'Sent',
      maxRounds: 1,
      inviteExpiresAt: new Date(NOW.getTime() + HOUR),
    });
    const row = event.participants[0]!;
    expect(formFor(event, row, 'EQUAL', [50], 0).actions).toEqual(['approve', 'reject', 'counter']);
    expect(formFor(event, row, 'EQUAL', [50], 1).actions).toEqual(['approve', 'reject']);
    expect(formFor(event, row, 'RPS_CHALLENGE', [50], 0).counter.pctSteps).toBeNull();
    expect(formFor(event, { ...row, status: 'Accepted' }, 'EQUAL', [50], 0).actions).toEqual([]);
    expect(formFor({ ...event, state: 'Cancelled' }, row, 'EQUAL', [50], 0).actions).toEqual([]);
    expect(
      formFor(event, row, 'EQUAL', [50], 0, new Date(NOW.getTime() + 2 * HOUR)).actions,
    ).toEqual([]);

    await send([participant(PARTICIPANT_A)]);
    w.h.port.seed({ ...w.h.port.get(), maxRounds: 1 });
    w.h.store.rounds.push({ participantId: PARTICIPANT_A, roundNo: 1 } as never);
    expect(
      await reason(() =>
        w.h.service.respond(PARTICIPANT_A, {
          action: 'counter',
          pct: 50,
          startsAt: null,
          venueId: null,
        }),
      ),
    ).toBe('illegal_transition');
  });
});

/*
 * ------------------------------------------------------------------- in-app
 */

describe('in-app — the session instead of the token (PDD §8.4)', () => {
  it('shows and answers the account’s own invitation, and spends the emailed link', async () => {
    const tokens = await send([
      participant(PARTICIPANT_A, { userId: GUEST_USER }),
      participant(PARTICIPANT_B),
    ]);

    const view = await w.invitations.viewForUser(EVENT, GUEST_USER, CONTEXT);
    expect(view).toMatchObject({
      participantId: PARTICIPANT_A,
      form: { actions: ['approve', 'reject', 'counter'] },
    });

    const result = await w.invitations.respondForUser(
      EVENT,
      GUEST_USER,
      { action: 'approve' },
      CONTEXT,
    );
    expect(result).toMatchObject({ participantStatus: 'Accepted', state: 'PartiallyAccepted' });

    expect(
      await reason(() => w.invitations.viewByToken(EVENT, tokens.get(PARTICIPANT_A)!, CONTEXT)),
    ).toBe('invitation_used');
    expect((await w.invitations.viewForUser(EVENT, GUEST_USER, CONTEXT)).form.actions).toEqual([]);
  });

  it('is a 404 for somebody not on the list, or before the invitations are sent', async () => {
    w.h.port.seed(snapshot({ participants: [participant(PARTICIPANT_A, { userId: GUEST_USER })] }));
    expect(await reason(() => w.invitations.viewForUser(EVENT, GUEST_USER, CONTEXT))).toBe(
      'not_found',
    );
    await send([participant(PARTICIPANT_A, { userId: GUEST_USER })]);
    expect(await reason(() => w.invitations.viewForUser(EVENT, OUTSIDER, CONTEXT))).toBe(
      'not_found',
    );
    expect(
      await reason(() =>
        w.invitations.respondForUser(EVENT, OUTSIDER, { action: 'reject' }, CONTEXT),
      ),
    ).toBe('not_found');
  });

  it('refuses an in-app answer after expiry too', async () => {
    await send([participant(PARTICIPANT_A, { userId: GUEST_USER })]);
    vi.setSystemTime(new Date(NOW.getTime() + 73 * HOUR));
    expect(
      await reason(() =>
        w.invitations.respondForUser(EVENT, GUEST_USER, { action: 'approve' }, CONTEXT),
      ),
    ).toBe('invitation_expired');
  });
});

/*
 * ------------------------------------------------------------------ listener
 */

describe('event.participant.responded → organizer notification (PDD §8.4)', () => {
  function listener() {
    return new InvitationRespondedListener(
      w.h.port,
      w.h.store as never,
      w.content,
      w.notifications as never,
    );
  }

  it('sends new.event_decision for an acceptance or a refusal, keyed on the envelope', async () => {
    w.h.port.seed(
      snapshot({ state: 'Confirmed', participants: [participant(PARTICIPANT_A, { name: 'Ana' })] }),
    );
    await listener().onResponded(
      envelope({ participantId: PARTICIPANT_A, status: 'Accepted', state: 'Confirmed' }),
    );
    expect(w.notifications.trigger).toHaveBeenCalledWith({
      templateKey: 'new.event_decision',
      recipients: [{ userId: ACTOR.userId }],
      variables: {
        eventId: EVENT,
        eventTitle: 'Wine night',
        actorName: 'Ana',
        decision: 'accepted the invitation',
        stateText: 'Everyone is in: the event is confirmed.',
      },
      idempotencyKey: 'responded:env-1',
    });

    await listener().onResponded(
      envelope({ participantId: PARTICIPANT_A, status: 'Rejected', state: 'Cancelled' }, 'env-2'),
    );
    expect(w.notifications.trigger.mock.calls[1]?.[0].variables.decision).toBe(
      'declined the invitation',
    );
  });

  it('tells the organizer a declined challenge with new.rps_declined, and an accepted one as usual (P61, RPS-1)', async () => {
    w.h.port.seed(
      snapshot({
        type: 'date',
        participants: [participant(PARTICIPANT_A, { name: 'Ana', userId: GUEST_USER })],
      }),
    );
    await w.h.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'RPS_CHALLENGE' });

    await listener().onResponded(
      envelope({ participantId: PARTICIPANT_A, status: 'Rejected', state: 'Cancelled' }),
    );
    expect(w.notifications.trigger).toHaveBeenCalledWith({
      templateKey: 'new.rps_declined',
      recipients: [{ userId: ACTOR.userId }],
      variables: { eventId: EVENT, eventTitle: 'Wine night', challengeeName: 'Ana' },
      idempotencyKey: 'responded:env-1',
    });

    await listener().onResponded(
      envelope(
        { participantId: PARTICIPANT_A, status: 'Accepted', state: 'PartiallyAccepted' },
        'env-2',
      ),
    );
    expect(w.notifications.trigger.mock.calls[1]?.[0]).toMatchObject({
      templateKey: 'new.event_decision',
      variables: {
        stateText: 'The challenge is accepted: the Rock-Paper-Scissors match decides who pays.',
      },
    });
  });

  it('sends new.event_counter_proposal with what the round proposes', async () => {
    w.h.port.seed(
      snapshot({ state: 'Sent', participants: [participant(PARTICIPANT_A, { name: 'Ana' })] }),
    );
    await w.h.store.openRound({
      eventId: EVENT,
      participantId: PARTICIPANT_A,
      roundNo: 1,
      proposedPct: 40,
      proposedStartsAt: new Date('2026-10-03T18:00:00.000Z'),
      proposedVenueId: VENUE,
      expiresAt: new Date('2026-10-01T18:00:00.000Z'),
    });
    await listener().onResponded(
      envelope({ participantId: PARTICIPANT_A, status: 'CounterProposed', state: 'Sent' }),
    );
    expect(w.notifications.trigger.mock.calls[0]?.[0]).toMatchObject({
      templateKey: 'new.event_counter_proposal',
      variables: {
        participantName: 'Ana',
        proposal: 'Round 1: a 40% share, starting 2026-10-03T18:00:00.000Z, at Weinbar.',
      },
    });
  });

  it('ignores a malformed envelope, an unknown participant, and never rethrows', async () => {
    await listener().onResponded({
      id: 'x',
      name: 'event.participant.responded',
      subject: { type: 'user', id: 'u' },
      payload: {},
    } as never);
    w.h.port.seed(snapshot({ state: 'Sent' }));
    await listener().onResponded(
      envelope({ participantId: PARTICIPANT_B, status: 'Accepted', state: 'Sent' }),
    );
    w.notifications.trigger.mockRejectedValueOnce(new Error('queue down'));
    await expect(
      listener().onResponded(
        envelope({ participantId: PARTICIPANT_A, status: 'Accepted', state: 'Sent' }),
      ),
    ).resolves.toBeUndefined();
    expect(w.notifications.trigger).toHaveBeenCalledTimes(1);
  });
});

/*
 * -------------------------------------------------------------- HTTP seams
 */

describe('the routes', () => {
  it('maps the link’s refusals to 404, 409 and 410', async () => {
    expect(await caught(new CostShareRejectedError('invitation_used', 'used'))).toBeInstanceOf(
      ConflictException,
    );
    expect(await caught(new CostShareRejectedError('invitation_expired', 'gone'))).toBeInstanceOf(
      GoneException,
    );
    const used = (await caught(
      new CostShareRejectedError('invitation_used', 'used'),
    )) as ConflictException;
    expect(used.getResponse()).toMatchObject({ reason: 'invitation_used' });
  });

  it('makes the link public and both answers and the send idempotency-keyed', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, InvitationsController)).toBe(true);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, MyInvitationController)).toBeUndefined();
    for (const handler of [
      InvitationsController.prototype.respond,
      MyInvitationController.prototype.respond,
      CostShareController.prototype.send,
    ]) {
      expect(Reflect.getMetadata(REQUIRES_IDEMPOTENCY_KEY, handler)).toBe(true);
    }
    expect(Reflect.getMetadata('path', CostShareController.prototype.send)).toBe(
      'participants/send',
    );
  });

  it('refuses a body the union does not allow, before the service sees it', async () => {
    const service = { respondByToken: vi.fn(), respondForUser: vi.fn() };
    const link = new InvitationsController(service as never);
    await expect(
      link.respond({} as never, { eventId: EVENT }, {
        action: 'approve',
        participantId: PARTICIPANT_A,
        token: mintInvitationToken().token,
        pct: 50,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    const app = new MyInvitationController(service as never);
    await expect(
      app.respond({ id: GUEST_USER } as never, {} as never, { eventId: EVENT }, {
        action: 'maybe',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(service.respondByToken).not.toHaveBeenCalled();
    expect(service.respondForUser).not.toHaveBeenCalled();
  });

  it('passes the request region to the service and the token from the query', async () => {
    const service = {
      viewByToken: vi.fn(async () => ({})),
      viewForUser: vi.fn(async () => ({})),
      respondByToken: vi.fn(async () => ({})),
      respondForUser: vi.fn(async () => ({})),
    };
    const token = mintInvitationToken().token;
    const request = { geo: { country: 'DE' } } as never;
    await new InvitationsController(service as never).view(
      request,
      { eventId: EVENT },
      { t: token },
    );
    expect(service.viewByToken).toHaveBeenCalledWith(EVENT, token, { region: 'DE' });
    await new InvitationsController(service as never).respond(
      {} as never,
      { eventId: EVENT },
      {
        action: 'reject',
        participantId: PARTICIPANT_A,
        token,
      },
    );
    expect(service.respondByToken).toHaveBeenCalledWith(
      EVENT,
      { action: 'reject', participantId: PARTICIPANT_A, token },
      {},
    );
    const app = new MyInvitationController(service as never);
    await app.view({ id: GUEST_USER } as never, request, { eventId: EVENT });
    await app.respond(
      { id: GUEST_USER } as never,
      request,
      { eventId: EVENT },
      { action: 'approve' },
    );
    expect(service.viewForUser).toHaveBeenCalledWith(EVENT, GUEST_USER, { region: 'DE' });
    expect(service.respondForUser).toHaveBeenCalledWith(
      EVENT,
      GUEST_USER,
      { action: 'approve' },
      { region: 'DE' },
    );
  });
});
