/**
 * `RPS-5`'s binding — winner 0%, loser 100%, event confirmed (P58).
 *
 * The provider is cost-share's, not the game's, and that split is what these
 * tests are really about: the game hands over two user ids and this decides
 * what they cost. Everything asserted here is a rule the game module could not
 * have applied, because it does not know what a scheme or an apportionment is.
 */

import { describe, expect, it, vi } from 'vitest';
import { ORGANIZER_PARTY } from '@jeiger/contracts';

import { RpsBindingProvider } from '../../../src/modules/costshare/binding/rps-binding.provider.js';

const EVENT = 'e1111111-0000-4000-8000-000000000001';
const ORGANIZER = 'a1111111-0000-4000-8000-000000000001';
const INVITEE = 'a2222222-0000-4000-8000-000000000002';
const PARTICIPANT = 'p1111111-0000-4000-8000-000000000001';

function build(
  options: {
    readonly state?: string;
    readonly schemeCode?: string | undefined;
    readonly hasFiftyFifty?: boolean;
    readonly hasCustom?: boolean;
  } = {},
) {
  const applied: Record<string, unknown>[] = [];
  const saved: Record<string, unknown>[] = [];
  const transitions: unknown[][] = [];

  const snapshot = {
    eventId: EVENT,
    type: 'date',
    status: 'published',
    state: options.state ?? 'PartiallyAccepted',
    organizerUserId: ORGANIZER,
    groupId: null,
    currency: 'GBP',
    venueBusinessId: null,
    startsAt: new Date(),
    costSchemeId: 's1',
    estimatedCostMinor: 9000,
    inviteExpiresAt: null,
    maxRounds: 3,
    participants: [
      {
        id: PARTICIPANT,
        userId: INVITEE,
        name: 'Pat',
        status: 'Accepted',
        sharePct: null,
        respondedAt: new Date(),
        hasInviteToken: true,
        inviteTokenUsedAt: new Date(),
      },
    ],
    themeProductIds: [],
  };

  const events = {
    lockForNegotiation: vi.fn(async () => snapshot),
    applyNegotiation: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
      applied.push(patch);
    }),
  };

  const terms =
    options.schemeCode === undefined && 'schemeCode' in options
      ? undefined
      : {
          eventId: EVENT,
          schemeId: 's1',
          schemeCode: options.schemeCode ?? 'RPS_CHALLENGE',
          organizerSharePct: null,
          customShares: null,
          computedCostMinor: '9000',
          overrideCostMinor: null,
          currency: 'GBP',
          breakdown: [],
          computedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        };

  const store = {
    termsFor: vi.fn(async () => terms),
    saveTerms: vi.fn(async (row: Record<string, unknown>) => {
      saved.push(row);
    }),
    // Answers by code, so a test can remove one scheme from the catalogue
    // without removing the other.
    schemeByCode: vi.fn(async (_type: string, code: string) => {
      if (code === 'FIFTY_FIFTY' && options.hasFiftyFifty === false) return undefined;
      if (code === 'CUSTOM' && options.hasCustom === false) return undefined;
      return { id: code === 'CUSTOM' ? 'cu1' : 'ff1', code };
    }),
    appendTransitions: vi.fn(async (rows: unknown[]) => {
      transitions.push(rows);
    }),
  };

  const bus = { confirmed: vi.fn(async (..._args: unknown[]) => undefined) };
  const funnel = { record: vi.fn(async (..._args: unknown[]) => undefined) };
  const provider = new RpsBindingProvider(
    {} as never,
    store as never,
    events as never,
    bus as never,
    funnel as never,
  );
  return { provider, store, events, applied, saved, transitions, bus, funnel };
}

const MANAGER = {} as never;

describe('binding a result (RPS-5)', () => {
  it('the loser pays all of it, the winner none, and the event confirms', async () => {
    const harness = build();

    const result = await harness.provider.bindResult(
      { eventId: EVENT, winnerUserId: ORGANIZER, loserUserId: INVITEE },
      MANAGER,
    );

    expect(result).toEqual({ state: 'Confirmed', applied: true });
    expect(harness.applied[0]).toMatchObject({
      state: 'Confirmed',
      participants: [{ id: PARTICIPANT, sharePct: 100 }],
    });
    expect(harness.saved[0]).toMatchObject({
      organizerSharePct: 0,
      customShares: [
        { party: ORGANIZER_PARTY, pct: 0 },
        { party: PARTICIPANT, pct: 100 },
      ],
    });
  });

  it('…and the other way round when the organizer loses', async () => {
    const harness = build();

    await harness.provider.bindResult(
      { eventId: EVENT, winnerUserId: INVITEE, loserUserId: ORGANIZER },
      MANAGER,
    );

    expect(harness.saved[0]).toMatchObject({ organizerSharePct: 100 });
    expect(harness.applied[0]).toMatchObject({ participants: [{ id: PARTICIPANT, sharePct: 0 }] });
  });

  /*
   * It would read better for the scheme to stay `RPS_CHALLENGE`, so the row
   * still said *a game decided this* — and this provider did that until the
   * integration suite ran it against the real table.
   * `event_cost_shares_deferred_check` is
   * `(scheme_code = 'RPS_CHALLENGE') = (organizer_share_pct IS NULL)`: the code
   * records whether the cost has been decided, not how, and a decided game that
   * kept it would be a row claiming to still be waiting. *That a game decided
   * it* is in the append-only transition log instead, where nothing can rewrite
   * it (the next test).
   */
  it('rewrites the scheme to CUSTOM, because RPS_CHALLENGE means undecided', async () => {
    const harness = build();

    await harness.provider.bindResult(
      { eventId: EVENT, winnerUserId: ORGANIZER, loserUserId: INVITEE },
      MANAGER,
    );

    expect(harness.saved[0]).toMatchObject({ schemeCode: 'CUSTOM' });
    // `custom_shares_json` is non-null iff the scheme is CUSTOM, so the split
    // goes in it — the other half of the same pair of table constraints.
    expect(harness.saved[0]).toMatchObject({
      customShares: [
        { party: ORGANIZER_PARTY, pct: 0 },
        { party: PARTICIPANT, pct: 100 },
      ],
    });
    expect(harness.applied[0]).toHaveProperty('costSchemeId');
  });

  it('records the transition, so the event’s history says a game did it', async () => {
    const harness = build();

    await harness.provider.bindResult(
      { eventId: EVENT, winnerUserId: ORGANIZER, loserUserId: INVITEE },
      MANAGER,
    );

    expect(harness.transitions[0]?.[0]).toMatchObject({
      eventId: EVENT,
      trigger: 'rps_resolved',
      toState: 'Confirmed',
      actorKind: 'system',
    });
  });

  it('is idempotent: a redelivered job finds the event already confirmed', async () => {
    const harness = build({ state: 'Confirmed' });

    const result = await harness.provider.bindResult(
      { eventId: EVENT, winnerUserId: ORGANIZER, loserUserId: INVITEE },
      MANAGER,
    );

    expect(result).toEqual({ state: 'Confirmed', applied: false });
    expect(harness.saved).toHaveLength(0);
  });

  /*
   * P75, found by the Phase 3 gate: an RPS-confirmed Date Event published no
   * `event.confirmed`, so its venue was never asked (PDD §8.5, PRD §7.1 step 6)
   * and the Event funnel never counted it.
   */
  it('announces a confirmation as the negotiation paths do: event.confirmed and the funnel step', async () => {
    const harness = build();
    await harness.provider.announceConfirmed(EVENT);

    expect(harness.bus.confirmed).toHaveBeenCalledWith({
      eventId: EVENT,
      actorId: null,
      state: 'Confirmed',
    });
    expect(harness.funnel.record).toHaveBeenCalledWith('confirmed', {
      eventId: EVENT,
      eventType: 'date',
      properties: { decidedBy: 'rps' },
    });
  });

  it('refuses when the organizer changed the scheme while the game ran', async () => {
    const harness = build({ schemeCode: 'FIFTY_FIFTY' });

    const result = await harness.provider.bindResult(
      { eventId: EVENT, winnerUserId: ORGANIZER, loserUserId: INVITEE },
      MANAGER,
    );

    expect(result.applied).toBe(false);
    expect(harness.saved).toHaveLength(0);
  });

  it('refuses two user ids who are not this event’s parties', async () => {
    const harness = build();

    const result = await harness.provider.bindResult(
      {
        eventId: EVENT,
        winnerUserId: 'a9999999-0000-4000-8000-00000000000f',
        loserUserId: 'a8888888-0000-4000-8000-00000000000e',
      },
      MANAGER,
    );

    expect(result.applied).toBe(false);
    expect(harness.saved).toHaveLength(0);
  });
});

describe('the outage fallback (PDD §9.2)', () => {
  it('splits it 50-50, changes the scheme and confirms', async () => {
    const harness = build();

    const result = await harness.provider.fallBackToFiftyFifty(
      { eventId: EVENT, reason: 'server_outage' },
      MANAGER,
    );

    expect(result).toEqual({ state: 'Confirmed', applied: true });
    expect(harness.saved[0]).toMatchObject({
      schemeCode: 'FIFTY_FIFTY',
      organizerSharePct: 50,
    });
    expect(harness.applied[0]).toMatchObject({
      state: 'Confirmed',
      costSchemeId: 'ff1',
      participants: [{ id: PARTICIPANT, sharePct: 50 }],
    });
  });

  it('fails loudly when FIFTY_FIFTY is not in the catalogue', async () => {
    const harness = build({ hasFiftyFifty: false });

    await expect(
      harness.provider.fallBackToFiftyFifty({ eventId: EVENT, reason: 'server_outage' }, MANAGER),
    ).rejects.toThrow(/FIFTY_FIFTY/u);
  });

  /*
   * The same posture for the result path. Both schemes are seeded by `db:seed`,
   * so a missing row is an unseeded deployment — worth stopping at, rather than
   * leaving an event that cannot be confirmed and no line saying why.
   */
  it('fails loudly when CUSTOM is not in the catalogue', async () => {
    const harness = build({ hasCustom: false });

    await expect(
      harness.provider.bindResult(
        { eventId: EVENT, winnerUserId: ORGANIZER, loserUserId: INVITEE },
        MANAGER,
      ),
    ).rejects.toThrow(/CUSTOM/u);
  });

  it('is idempotent too', async () => {
    const harness = build({ state: 'Confirmed' });

    const result = await harness.provider.fallBackToFiftyFifty(
      { eventId: EVENT, reason: 'server_outage' },
      MANAGER,
    );

    expect(result.applied).toBe(false);
  });
});

describe('awaitsGame', () => {
  it('is true only while the scheme is the RPS Challenge', async () => {
    expect(await build().provider.awaitsGame(EVENT)).toBe(true);
    expect(await build({ schemeCode: 'CUSTOM' }).provider.awaitsGame(EVENT)).toBe(false);
  });
});
