/**
 * Tournaments — TASK-244b (`TRN-1`–`TRN-4`; PDD §8.14, ADR-182, PRD §12 q1355, q1358).
 *
 * The services over an in-memory store (`FakeTournamentStore`), a scripted
 * `can()` and scripted flags. The acceptance case: an organizer without
 * `tournament.create` is refused `plan`; one with it publishes a pickleball
 * doubles division, two entries register free, their partners accept and the
 * draw locks. Then the rules around it: the completion grant, paid entry,
 * plan limits, capacity under the division lock, partner answers, the
 * waitlist offer and its lapse, and the admin ruleset console. The SQL is the
 * integration suite's.
 */

import {
  PICKLEBALL_USAP_2026_PRESET,
  TABLE_TENNIS_ITTF_2026_PRESET,
  TENNIS_USTA_FAC_2025_PRESET,
  TOURNAMENT_EMAIL_INVITEE_NAME,
  TournamentBrowsePageSchema,
  TournamentEntryViewSchema,
  TournamentRulesetSummarySchema,
  TournamentRulesetViewSchema,
  TournamentStageViewSchema,
  TournamentViewSchema,
  allow,
  configKey,
  deny,
  roundRobinMatchCount,
  ustaDrawSheet,
  type Decision,
  type FeatureKey,
  type FlagKey,
} from '@jeiger/contracts';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { divisionLockKey } from '../../../src/modules/tournament/tournament.store.js';
import { settleDivision } from '../../../src/modules/tournament/tournament-admission.js';
import { TournamentAdmissionService } from '../../../src/modules/tournament/tournament-admission.service.js';
import {
  entryOfSource,
  planDivisionDraw,
  seedOrder,
  ustaSeedProblem,
} from '../../../src/modules/tournament/tournament-draw.js';
import {
  TournamentRejectedError,
  httpErrorOf,
} from '../../../src/modules/tournament/tournament.errors.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../../src/modules/tournament/tournament-gate.service.js';
import {
  TournamentOrganizerService,
  mergeFormatSettings,
  storedFormatSettings,
  type DivisionInput,
} from '../../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentFeeBillService } from '../../../src/modules/tournament/tournament-fee-bill.service.js';
import { TournamentPaymentService } from '../../../src/modules/tournament/tournament-payment.service.js';
import { TournamentReadService } from '../../../src/modules/tournament/tournament-read.service.js';
import {
  TournamentRegistrationService,
  inviteTokenHash,
} from '../../../src/modules/tournament/tournament-registration.service.js';
import { TournamentRulesetService } from '../../../src/modules/tournament/tournament-ruleset.service.js';
import { FakeFeeBillStore } from './fake-fee-bill-store.js';
import { FakeNotifier, FakeVault } from './fake-notifier.js';
import { FakeMoney } from './fake-payment-ports.js';
import { FakeTournamentStore } from './fake-tournament-store.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-0000000244a1';
const ADMIN = 'aaaaaaaa-0000-4000-8000-0000000244a9';
const ANA = 'bbbbbbbb-0000-4000-8000-0000000244b1';
const BEN = 'bbbbbbbb-0000-4000-8000-0000000244b2';
const CY = 'bbbbbbbb-0000-4000-8000-0000000244b3';
const DEE = 'bbbbbbbb-0000-4000-8000-0000000244b4';
const EVE = 'bbbbbbbb-0000-4000-8000-0000000244b5';
const NAMES: Record<string, string> = {
  [ORGANIZER]: 'Olive',
  [ANA]: 'Ana',
  [BEN]: 'Ben',
  [CY]: 'Cy',
  [DEE]: 'Dee',
  [EVE]: 'Eve',
};
const NOW = new Date('2026-12-01T12:00:00.000Z');
const HOUR = 3_600_000;
const MINUTE = 60_000;

const DOUBLES: DivisionInput = {
  name: 'Mixed doubles 3.5',
  entryKind: 'doubles',
  format: 'round_robin',
  formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
  capacity: 8,
  entryFeeMinor: 0,
};

/** `can()` answers per key; anything not scripted is refused at `plan`. */
class ScriptedResolver {
  readonly answers = new Map<FeatureKey, Decision>();

  grantAll(): void {
    this.answers.set('tournament.create', allow());
    this.answers.set('tournament.paid_entry', allow());
    this.answers.set(
      'tournament.max_entrants',
      allow({ limit: 64, remaining: null, resetsAt: null }),
    );
    this.answers.set(
      'tournament.divisions_max',
      allow({ limit: 4, remaining: null, resetsAt: null }),
    );
  }

  async can(_context: unknown, key: FeatureKey): Promise<Decision> {
    return this.answers.get(key) ?? deny('plan', { upgradePath: 'organizer_pro' });
  }
}

interface Harness {
  readonly notifier: FakeNotifier;
  readonly vault: FakeVault;
  readonly store: FakeTournamentStore;
  readonly resolver: ScriptedResolver;
  readonly flags: Set<FlagKey>;
  readonly organizer: TournamentOrganizerService;
  readonly registration: TournamentRegistrationService;
  readonly reads: TournamentReadService;
  readonly rulesets: TournamentRulesetService;
  readonly audit: { record: ReturnType<typeof vi.fn> };
  readonly rulesetId: string;
}

function harness(): Harness {
  const store = new FakeTournamentStore();
  const ruleset = store.seedRuleset({
    sport: 'pickleball',
    key: 'pickleball_usap_2026',
    version: 1,
    name: 'USA Pickleball 2026',
    settings: PICKLEBALL_USAP_2026_PRESET,
    status: 'published',
    createdBy: null,
    publishedAt: new Date('2026-11-25T00:00:00.000Z'),
  });
  const resolver = new ScriptedResolver();
  const flags = new Set<FlagKey>(['tournaments', 'tournaments_pickleball']);
  const flagReader = { isOn: async (key: FlagKey) => flags.has(key) };
  const gate = new TournamentGate(resolver as never, flagReader as never);
  const config = { get: async (key: string) => configKey(key)?.default };
  const admission = new TournamentAdmissionService(store.asStore(), config as never);
  const names = {
    displayNamesOf: async (ids: readonly string[]) =>
      new Map(ids.flatMap((id) => (NAMES[id] === undefined ? [] : [[id, NAMES[id]] as const]))),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const money = new FakeMoney();
  const notifier = new FakeNotifier();
  const vault = new FakeVault();
  const payments = new TournamentPaymentService(
    store.asStore(),
    admission,
    gate,
    config as never,
    money.fees as never,
    money.payouts as never,
    money.billing as never,
    money.ledger as never,
    money.stripe as never,
    notifier.asNotifier(),
  );
  return {
    notifier,
    vault,
    store,
    resolver,
    flags,
    organizer: new TournamentOrganizerService(
      store.asStore(),
      gate,
      admission,
      payments,
      new TournamentFeeBillService(
        new FakeFeeBillStore(store).asStore(),
        payments,
        config as never,
        audit as never,
        money.billing as never,
        money.ledger as never,
        notifier.asNotifier(),
      ),
      names,
      notifier.asNotifier(),
      audit as never,
    ),
    registration: new TournamentRegistrationService(
      store.asStore(),
      gate,
      admission,
      config as never,
      names,
      payments,
      vault,
      notifier.asNotifier(),
    ),
    reads: new TournamentReadService(store.asStore(), gate, names),
    rulesets: new TournamentRulesetService(store.asStore(), audit as never),
    audit,
    rulesetId: ruleset.id,
  };
}

const actor = (userId: string = ORGANIZER): TournamentActor => ({
  userId,
  entitlement: { userId, audience: 'organizer' },
  flags: { userId },
});
const entrant = (userId: string) => ({ userId, flags: { userId } });

async function rejection(run: () => Promise<unknown>): Promise<TournamentRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof TournamentRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

async function draft(
  h: Harness,
  division: DivisionInput = DOUBLES,
): Promise<{ id: string; divisionId: string }> {
  const created = await h.organizer.create(actor(), {
    sport: 'pickleball',
    title: 'Winter Classic',
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: new Date('2027-01-16T14:00:00.000Z'),
    endsAt: new Date('2027-01-16T22:00:00.000Z'),
  });
  const withDivision = await h.organizer.addDivision(actor(), created.id, division);
  const divisionId = withDivision.divisions[0]?.id ?? '';
  return { id: created.id, divisionId };
}

async function openTournament(h: Harness, division: DivisionInput = DOUBLES) {
  const t = await draft(h, division);
  await h.organizer.publish(actor(), t.id, NOW);
  await h.organizer.openRegistration(actor(), t.id);
  return t;
}

describe('tournaments: the acceptance flow (TASK-244b)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('refuses an organizer without tournament.create at plan', async () => {
    h.resolver.grantAll();
    const t = await draft(h);
    h.resolver.answers.delete('tournament.create');
    const refused = await rejection(async () => h.organizer.publish(actor(), t.id, NOW));
    expect(refused.reason).toBe('capability');
    expect(refused.details).toMatchObject({ featureKey: 'tournament.create', reason: 'plan' });
    const forbidden = httpErrorOf(refused);
    expect(forbidden).toBeInstanceOf(ForbiddenException);
    expect((forbidden as ForbiddenException).getResponse()).toMatchObject({ reason: 'plan' });
  });

  it('publishes a doubles division, registers two teams free, and locks the draw', async () => {
    h.resolver.grantAll();
    const t = await draft(h);
    const published = await h.organizer.publish(actor(), t.id, NOW);
    expect(TournamentViewSchema.parse(published).status).toBe('published');
    expect(published.rulesetSnapshot).toEqual(PICKLEBALL_USAP_2026_PRESET);
    expect(published.completionGrantAt).toBe(NOW.toISOString());
    await h.organizer.openRegistration(actor(), t.id);

    const first = await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { partnerUserId: BEN },
      NOW,
    );
    const second = await h.registration.register(
      entrant(CY),
      t.id,
      t.divisionId,
      { partnerUserId: DEE },
      NOW,
    );
    expect(first.admission).toBe('pending_partner');
    expect(first.displayName).toBe('Ana');
    expect(first.members.map((member) => member.status)).toEqual(['accepted', 'invited']);

    const accepted = await h.registration.answerPartner(entrant(BEN), t.id, first.id, true, NOW);
    await h.registration.answerPartner(entrant(DEE), t.id, second.id, true, NOW);
    expect(TournamentEntryViewSchema.parse(accepted)).toMatchObject({
      admission: 'confirmed',
      displayName: 'Ana / Ben',
    });

    await h.organizer.closeRegistration(actor(), t.id);
    const locked = await h.organizer.lockDraw(actor(), t.id, NOW);
    expect(locked.status).toBe('draw_locked');
    expect(locked.divisions[0]?.status).toBe('drawn');

    const draw = await h.reads.publicDraw(t.id, t.divisionId, {});
    expect(draw).toHaveLength(1);
    const [stage] = draw;
    expect(TournamentStageViewSchema.parse(stage).kind).toBe('round_robin');
    expect(stage?.matches).toHaveLength(roundRobinMatchCount(2));
    expect(new Set([stage?.matches[0]?.entryA, stage?.matches[0]?.entryB])).toEqual(
      new Set([first.id, second.id]),
    );
    expect(h.store.audit.map((row) => row.action)).toEqual([
      'published',
      'registration_opened',
      'registration_closed',
      'draw_locked',
    ]);
  });
});

describe('the completion grant (q1358)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.resolver.grantAll();
  });

  it('lets a published tournament run when only the plan refuses', async () => {
    const t = await draft(h);
    await h.organizer.publish(actor(), t.id, NOW);
    h.resolver.answers.delete('tournament.create');
    const opened = await h.organizer.openRegistration(actor(), t.id);
    expect(opened.status).toBe('registration_open');
    const staff = await h.organizer.addStaff(actor(), t.id, EVE, 'scorer');
    expect(staff).toEqual([expect.objectContaining({ userId: EVE, role: 'scorer' })]);
  });

  it('never covers a refusal other than plan', async () => {
    const t = await draft(h);
    await h.organizer.publish(actor(), t.id, NOW);
    h.resolver.answers.set('tournament.create', deny('flag'));
    const refused = await rejection(async () => h.organizer.openRegistration(actor(), t.id));
    expect(refused.details).toMatchObject({ reason: 'flag' });
  });

  it('never covers editing a draft or publishing', async () => {
    const t = await draft(h);
    h.resolver.answers.delete('tournament.create');
    const refused = await rejection(async () => h.organizer.publish(actor(), t.id, NOW));
    expect(refused.details).toMatchObject({ reason: 'plan' });
  });

  it('lets an organizer cancel whatever the plan says', async () => {
    const t = await draft(h);
    h.resolver.answers.clear();
    const cancelled = await h.organizer.cancel({ userId: ORGANIZER }, t.id, 'rained off');
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.divisions[0]?.status).toBe('cancelled');
  });
});

describe('organizer rules', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.resolver.grantAll();
  });

  it('asks tournament.paid_entry for a fee, and takes the division once it is granted', async () => {
    const created = await h.organizer.create(actor(), {
      sport: 'pickleball',
      title: 'Paid',
      region: 'US',
      currency: 'USD',
      timezone: 'UTC',
      startsAt: NOW,
      endsAt: NOW,
    });
    h.resolver.answers.delete('tournament.paid_entry');
    const unpaid = await rejection(async () =>
      h.organizer.addDivision(actor(), created.id, { ...DOUBLES, entryFeeMinor: 2500 }),
    );
    expect(unpaid.details).toMatchObject({ featureKey: 'tournament.paid_entry', reason: 'plan' });
    h.resolver.answers.set('tournament.paid_entry', allow());
    const priced = await h.organizer.addDivision(actor(), created.id, {
      ...DOUBLES,
      entryFeeMinor: 2500,
    });
    expect(priced.divisions[0]?.entryFeeMinor).toBe(2500);
    expect(httpErrorOf(unpaid)).toBeInstanceOf(ForbiddenException);
    expect(httpErrorOf(new TournamentRejectedError('rail_unavailable', 'x'))).toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('holds a division to tournament.max_entrants and the count to tournament.divisions_max', async () => {
    h.resolver.answers.set(
      'tournament.max_entrants',
      allow({ limit: 8, remaining: null, resetsAt: null }),
    );
    h.resolver.answers.set(
      'tournament.divisions_max',
      allow({ limit: 1, remaining: null, resetsAt: null }),
    );
    const t = await draft(h);
    const tooBig = await rejection(async () =>
      h.organizer.updateDivision(actor(), t.id, t.divisionId, { capacity: 9 }),
    );
    expect(tooBig.reason).toBe('capacity_over_limit');
    const tooMany = await rejection(async () => h.organizer.addDivision(actor(), t.id, DOUBLES));
    expect(tooMany.reason).toBe('divisions_over_limit');
  });

  it('refuses a division the ruleset does not offer, and pools that cannot draw', async () => {
    const created = await h.organizer.create(actor(), {
      sport: 'pickleball',
      title: 'Teams',
      region: 'US',
      currency: 'USD',
      timezone: 'UTC',
      startsAt: NOW,
      endsAt: NOW,
    });
    const team = await rejection(async () =>
      h.organizer.addDivision(actor(), created.id, { ...DOUBLES, entryKind: 'team' }),
    );
    expect(team.reason).toBe('ruleset_mismatch');
    const pools = await rejection(async () =>
      h.organizer.addDivision(actor(), created.id, { ...DOUBLES, format: 'pools_knockout' }),
    );
    expect(pools.details).toMatchObject({ problem: 'pools_required' });
  });

  it('refuses a sport whose flag is off, at flag', async () => {
    h.flags.delete('tournaments_pickleball');
    const refused = await rejection(async () =>
      h.organizer.create(actor(), {
        sport: 'pickleball',
        title: 'Off',
        region: 'US',
        currency: 'USD',
        timezone: 'UTC',
        startsAt: NOW,
        endsAt: NOW,
      }),
    );
    expect(refused.details).toMatchObject({ reason: 'flag' });
  });

  it('refuses publishing twice, and anybody else’s tournament as not found', async () => {
    const t = await draft(h);
    await h.organizer.publish(actor(), t.id, NOW);
    expect((await rejection(async () => h.organizer.publish(actor(), t.id, NOW))).reason).toBe(
      'transition',
    );
    const stranger = await rejection(async () => h.organizer.openRegistration(actor(EVE), t.id));
    expect(httpErrorOf(stranger)).toBeInstanceOf(NotFoundException);
  });

  it('draws manual seeds first, then registration order', async () => {
    const t = await openTournament(h, {
      ...DOUBLES,
      entryKind: 'singles',
      format: 'single_elimination',
    });
    const ids: string[] = [];
    for (const player of [ANA, BEN, CY]) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the point
      ids.push((await h.registration.register(entrant(player), t.id, t.divisionId, {}, NOW)).id);
    }
    await h.organizer.setSeed(actor(), t.id, ids[2] ?? '', 1);
    await h.organizer.closeRegistration(actor(), t.id);
    await h.organizer.lockDraw(actor(), t.id, NOW);
    expect(h.store.entries.get(ids[2] ?? '')?.seed).toBe(1);
    expect(h.store.entries.get(ids[0] ?? '')?.seed).toBe(2);
    // Three entrants: seed 1 has the bye, so one first-round match and a final.
    expect(h.store.matches).toHaveLength(2);
  });

  it('refuses to lock a division with fewer than two confirmed entries', async () => {
    const t = await openTournament(h);
    await h.organizer.closeRegistration(actor(), t.id);
    const refused = await rejection(async () => h.organizer.lockDraw(actor(), t.id, NOW));
    expect(refused.reason).toBe('too_few_entries');
  });
});

describe('registration under the division lock', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.resolver.grantAll();
  });

  it('confirms exactly the capacity and waitlists the rest, taking the division lock', async () => {
    const t = await openTournament(h, { ...DOUBLES, entryKind: 'singles', capacity: 2 });
    const answers = await Promise.all(
      [ANA, BEN, CY, DEE].map(async (player) =>
        h.registration.register(entrant(player), t.id, t.divisionId, {}, NOW),
      ),
    );
    expect(answers.filter((entry) => entry.admission === 'confirmed')).toHaveLength(2);
    expect(answers.filter((entry) => entry.admission === 'waitlisted')).toHaveLength(2);
    expect(h.store.locks).toContain(divisionLockKey(t.divisionId));
  });

  it('refuses a second entry by the same person, and a closed registration', async () => {
    const t = await openTournament(h, { ...DOUBLES, entryKind: 'singles' });
    await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    const twice = await rejection(async () =>
      h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW),
    );
    expect(twice.reason).toBe('already_entered');
    expect(httpErrorOf(twice)).toBeInstanceOf(ConflictException);
    await h.organizer.closeRegistration(actor(), t.id);
    const closed = await rejection(async () =>
      h.registration.register(entrant(BEN), t.id, t.divisionId, {}, NOW),
    );
    expect(closed.reason).toBe('registration_closed');
  });

  it('asks a doubles captain for a partner, and refuses one in singles', async () => {
    const t = await openTournament(h);
    expect(
      (
        await rejection(async () =>
          h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW),
        )
      ).reason,
    ).toBe('partner_required');
    expect(
      (
        await rejection(async () =>
          h.registration.register(entrant(ANA), t.id, t.divisionId, { partnerUserId: ANA }, NOW),
        )
      ).reason,
    ).toBe('partner_invalid');
  });

  it('answers 404 to a player when tournaments are switched off', async () => {
    const t = await openTournament(h, { ...DOUBLES, entryKind: 'singles' });
    h.flags.delete('tournaments');
    const off = await rejection(async () =>
      h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW),
    );
    expect(off.reason).toBe('not_found');
  });
});

describe('partners and the waitlist', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.resolver.grantAll();
  });

  it('withdraws the entry a partner declines, and offers its place to the waitlist head', async () => {
    const t = await openTournament(h, { ...DOUBLES, capacity: 2 });
    const first = await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { partnerUserId: BEN },
      NOW,
    );
    const second = await h.registration.register(
      entrant(CY),
      t.id,
      t.divisionId,
      { partnerUserId: DEE },
      NOW,
    );
    expect(second.admission).toBe('pending_partner');
    // Eve's team arrives when both places are held: waitlisted, and her partner accepts.
    const third = await h.registration.register(
      entrant(EVE),
      t.id,
      t.divisionId,
      { partnerUserId: ADMIN },
      NOW,
    );
    expect(third.admission).toBe('waitlisted');
    await h.registration.answerPartner(entrant(ADMIN), t.id, third.id, true, NOW);

    const declined = await h.registration.answerPartner(entrant(BEN), t.id, first.id, false, NOW);
    expect(declined.admission).toBe('withdrawn');
    const offered = h.store.entries.get(third.id);
    expect(offered?.admission).toBe('offered');
    expect(offered?.offerExpiresAt?.getTime()).toBe(NOW.getTime() + 120 * MINUTE);

    const taken = await h.registration.acceptOffer(entrant(EVE), t.id, third.id, NOW);
    expect(taken.admission).toBe('confirmed');
  });

  it('lapses a partner invitation after tournament.partner_accept_hours', async () => {
    const t = await openTournament(h);
    const entry = await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { partnerUserId: BEN },
      NOW,
    );
    const late = new Date(NOW.getTime() + 72 * HOUR + 1);
    const lapsed = await rejection(async () =>
      h.registration.answerPartner(entrant(BEN), t.id, entry.id, true, late),
    );
    expect(lapsed.reason).toBe('invite_expired');
  });

  it('lapses an offer nobody took, and the next team is offered the place', async () => {
    const t = await openTournament(h, { ...DOUBLES, entryKind: 'singles', capacity: 1 });
    const first = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    const second = await h.registration.register(entrant(BEN), t.id, t.divisionId, {}, NOW);
    const third = await h.registration.register(entrant(CY), t.id, t.divisionId, {}, NOW);
    await h.registration.withdraw(entrant(ANA), t.id, first.id, NOW);
    expect(h.store.entries.get(second.id)?.admission).toBe('offered');

    const late = new Date(NOW.getTime() + 121 * MINUTE);
    const lapsed = await rejection(async () =>
      h.registration.acceptOffer(entrant(BEN), t.id, second.id, late),
    );
    expect(lapsed.reason).toBe('offer_expired');
    // The refusal rolled its own transaction back in PostgreSQL; the fake keeps the
    // settlement, which is what the next touch would write anyway.
    expect(h.store.entries.get(second.id)?.admission).toBe('withdrawn');
    expect(h.store.entries.get(third.id)?.admission).toBe('offered');
  });

  it('lists a person’s own entries', async () => {
    const t = await openTournament(h);
    await h.registration.register(entrant(ANA), t.id, t.divisionId, { partnerUserId: BEN }, NOW);
    const mine = await h.registration.mine(BEN);
    expect(mine).toEqual([
      expect.objectContaining({ tournamentTitle: 'Winter Classic', divisionName: DOUBLES.name }),
    ]);
  });
});

describe('the ruleset console (TRN-2, q1353)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('creates, publishes, freezes and versions a ruleset, audited', async () => {
    const created = await h.rulesets.create(
      {
        sport: 'pickleball',
        key: 'pickleball_rally_local',
        name: 'Rally to 15',
        settings: { ...PICKLEBALL_USAP_2026_PRESET, scoring: 'rally', pointsToWin: 15 },
      },
      ADMIN,
    );
    expect(TournamentRulesetViewSchema.parse(created)).toMatchObject({
      version: 1,
      status: 'draft',
    });
    const published = await h.rulesets.publish(created.id, ADMIN, NOW);
    expect(published.status).toBe('published');
    const frozen = await rejection(async () => h.rulesets.update(created.id, { name: 'x' }, ADMIN));
    expect(frozen.reason).toBe('transition');
    const next = await h.rulesets.newVersion(created.id, ADMIN);
    expect(next).toMatchObject({ key: 'pickleball_rally_local', version: 2, status: 'draft' });
    const retired = await h.rulesets.retire(created.id, ADMIN, NOW);
    expect(retired.status).toBe('retired');
    expect(h.audit.record.mock.calls.map((call) => (call[0] as { action: string }).action)).toEqual(
      [
        'tournament.ruleset.create',
        'tournament.ruleset.publish',
        'tournament.ruleset.version',
        'tournament.ruleset.retire',
      ],
    );
  });

  it('refuses settings the sport’s schema refuses, naming the path', async () => {
    const refused = await rejection(async () =>
      h.rulesets.create(
        {
          sport: 'pickleball',
          key: 'bad',
          name: 'Bad',
          settings: { ...PICKLEBALL_USAP_2026_PRESET, pointsToWin: 2 },
        },
        ADMIN,
      ),
    );
    expect(refused).toMatchObject({ reason: 'invalid_settings', details: { path: 'pointsToWin' } });
    const sport = await rejection(async () =>
      h.rulesets.create({ sport: 'golf', key: 'golf', name: 'Golf', settings: {} }, ADMIN),
    );
    expect(sport.reason).toBe('invalid_settings');
  });

  it('TASK-245: writes tennis and table tennis rulesets, refusing another sport’s settings', async () => {
    const tennis = await h.rulesets.create(
      {
        sport: 'tennis',
        key: 'tennis_usta_fac_2025',
        name: 'USTA',
        settings: TENNIS_USTA_FAC_2025_PRESET,
      },
      ADMIN,
    );
    expect(TournamentRulesetViewSchema.parse(tennis).settings).toEqual(TENNIS_USTA_FAC_2025_PRESET);
    const tableTennis = await h.rulesets.create(
      {
        sport: 'table_tennis',
        key: 'table_tennis_ittf_2026',
        name: 'ITTF',
        settings: TABLE_TENNIS_ITTF_2026_PRESET,
      },
      ADMIN,
    );
    expect(tableTennis.settings).toEqual(TABLE_TENNIS_ITTF_2026_PRESET);
    const crossed = await rejection(async () =>
      h.rulesets.create(
        {
          sport: 'tennis',
          key: 'crossed',
          name: 'Crossed',
          settings: TABLE_TENNIS_ITTF_2026_PRESET,
        },
        ADMIN,
      ),
    );
    expect(crossed).toMatchObject({ reason: 'invalid_settings', details: { path: 'sport' } });
    const offLine = await rejection(async () =>
      h.rulesets.create(
        {
          sport: 'tennis',
          key: 'off_line',
          name: 'Tiebreak at 4–4 in six-game sets',
          settings: { ...TENNIS_USTA_FAC_2025_PRESET, tiebreakAt: 4 },
        },
        ADMIN,
      ),
    );
    expect(offLine).toMatchObject({ reason: 'invalid_settings', details: { path: 'tiebreakAt' } });
  });

  it('only lets a new tournament take a published ruleset', async () => {
    h.resolver.grantAll();
    const created = await h.rulesets.create(
      {
        sport: 'pickleball',
        key: 'draft_only',
        name: 'Draft',
        settings: PICKLEBALL_USAP_2026_PRESET,
      },
      ADMIN,
    );
    const refused = await rejection(async () =>
      h.organizer.create(actor(), {
        sport: 'pickleball',
        title: 'Draft rules',
        region: 'US',
        currency: 'USD',
        timezone: 'UTC',
        startsAt: NOW,
        endsAt: NOW,
        rulesetId: created.id,
      }),
    );
    expect(refused.reason).toBe('no_ruleset');
  });
});

describe('pure parts', () => {
  const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

  it('settles lapsed invitations and offers, then offers only complete waitlisted entries', () => {
    const decision = settleDivision({
      capacity: 2,
      now: NOW,
      promote: true,
      entries: [
        { id: 'a', admission: 'pending_partner', offerExpiresAt: null, createdAt: at(-10) },
        { id: 'b', admission: 'offered', offerExpiresAt: at(-1), createdAt: at(-9) },
        { id: 'c', admission: 'waitlisted', offerExpiresAt: null, createdAt: at(-8) },
        { id: 'd', admission: 'waitlisted', offerExpiresAt: null, createdAt: at(-7) },
        { id: 'e', admission: 'waitlisted', offerExpiresAt: null, createdAt: at(-6) },
      ],
      members: [
        { id: 'a1', entryId: 'a', status: 'invited', inviteExpiresAt: at(-1) },
        { id: 'c1', entryId: 'c', status: 'invited', inviteExpiresAt: at(60) },
        { id: 'd1', entryId: 'd', status: 'accepted', inviteExpiresAt: null },
        { id: 'e1', entryId: 'e', status: 'accepted', inviteExpiresAt: null },
      ],
    });
    expect(decision.lapsedInvites).toEqual([{ memberId: 'a1', entryId: 'a' }]);
    expect(decision.lapsedOffers).toEqual(['b']);
    // Two places free; `c` still waits for its partner, so `d` and `e` are offered.
    expect(decision.offers).toEqual(['d', 'e']);
    expect(
      settleDivision({ entries: [], members: [], capacity: 1, now: NOW, promote: false }),
    ).toEqual({ lapsedInvites: [], lapsedOffers: [], lapsedPayments: [], offers: [] });
  });

  it('orders seeds manual-first and maps seed sources to entries', () => {
    const order = seedOrder([
      { id: 'x', seed: null, createdAt: at(1) },
      { id: 'y', seed: 2, createdAt: at(3) },
      { id: 'z', seed: null, createdAt: at(0) },
      { id: 'w', seed: 1, createdAt: at(2) },
    ]);
    expect(order).toEqual(['w', 'y', 'z', 'x']);
    expect(entryOfSource({ kind: 'seed', seed: 3 }, order)).toBe('z');
    expect(entryOfSource({ kind: 'winner', round: 1, slot: 0 }, order)).toBeNull();
  });

  it('plans every format from the engine', () => {
    const none = { pools: null, qualifiersPerPool: null, thirdPlace: false };
    expect(planDivisionDraw('round_robin', none, 5)[0]?.matches).toHaveLength(10);
    expect(planDivisionDraw('single_elimination', none, 6)[0]?.matches).toHaveLength(5);
    expect(
      planDivisionDraw('single_elimination', { ...none, thirdPlace: true }, 8)[0]?.matches,
    ).toHaveLength(8);
    const pools = planDivisionDraw(
      'pools_knockout',
      { pools: 2, qualifiersPerPool: 2, thirdPlace: false },
      8,
    );
    expect(pools.map((stage) => [stage.kind, stage.status, stage.matches.length])).toEqual([
      ['pools', 'generated', 12],
      ['single_elimination', 'pending', 3],
    ]);
    expect(() =>
      planDivisionDraw('pools_knockout', { pools: 4, qualifiersPerPool: 3, thirdPlace: false }, 8),
    ).toThrow(RangeError);
  });

  it('merges a division edit’s format settings, clearing pools when the format leaves them', () => {
    const current = {
      format: 'pools_knockout' as const,
      formatSettings: { pools: 2, qualifiersPerPool: 2, thirdPlace: true },
    };
    expect(mergeFormatSettings(current, { formatSettings: { pools: 4 } })).toEqual({
      pools: 4,
      qualifiersPerPool: 2,
      thirdPlace: true,
    });
    expect(mergeFormatSettings(current, { format: 'round_robin', formatSettings: {} })).toEqual({
      pools: null,
      qualifiersPerPool: null,
      thirdPlace: true,
    });
  });

  it('TASK-245a: plans a double elimination as one stage of bracketed matches (q1375)', () => {
    const none = { pools: null, qualifiersPerPool: null, thirdPlace: false };
    const [stage, ...rest] = planDivisionDraw('double_elimination', none, 8);
    expect(rest).toEqual([]);
    expect(stage).toMatchObject({
      kind: 'double_elimination',
      status: 'generated',
      settings: { grandFinalReset: 'double' },
    });
    // 2n − 3 matches before the grand final, then the grand final and its reset.
    expect(stage?.matches).toHaveLength(2 * 8 - 3 + 2);
    const brackets = new Set(stage?.matches.map((match) => match.bracket));
    expect(brackets).toEqual(new Set(['winners', 'losers', 'grand_final']));
    const single = planDivisionDraw(
      'double_elimination',
      { ...none, grandFinalReset: 'none' },
      6,
    )[0];
    expect(single?.matches).toHaveLength(2 * 6 - 3);
    expect(single?.settings).toEqual({ grandFinalReset: 'none' });
    // Every other format's matches name no bracket.
    expect(
      planDivisionDraw('single_elimination', none, 6)[0]?.matches.every(
        (match) => match.bracket === null,
      ),
    ).toBe(true);
  });

  it('TASK-245a: draws a USTA sheet from the organizer’s seeds and stores the lot’s seed (q1374)', () => {
    const usta = {
      pools: null,
      qualifiersPerPool: null,
      thirdPlace: false,
      seeding: 'usta' as const,
    };
    const [stage] = planDivisionDraw('single_elimination', usta, 12, {
      seeded: 4,
      lotSeed: 'lot-245a',
    });
    const sheet = ustaDrawSheet(12, { seeds: 4, lotSeed: 'lot-245a' });
    expect(stage?.settings).toEqual({
      thirdPlace: false,
      seeding: 'usta',
      seeds: 4,
      lotSeed: 'lot-245a',
      lines: sheet.lines,
    });
    expect(
      stage?.matches.map((match) => [match.round, match.slot, match.sourceA, match.sourceB]),
    ).toEqual(sheet.matches.map((match) => [match.round, match.slot, match.a, match.b]));
    // A bye is never a match: 12 entrants, 11 matches.
    expect(stage?.matches).toHaveLength(11);
    // Seeds 1 and 2 on the first and last lines.
    expect(sheet.lines[0]).toBe(1);
    expect(sheet.lines.at(-1)).toBe(2);
    // Seed counts: a power of two within ustaMaxSeeds (12 entrants → 4).
    expect(ustaSeedProblem(12, 4)).toBeNull();
    expect(ustaSeedProblem(12, 0)).toBeNull();
    expect(ustaSeedProblem(12, 3)).toEqual({ max: 4 });
    expect(ustaSeedProblem(12, 8)).toEqual({ max: 4 });
    expect(() =>
      planDivisionDraw('single_elimination', usta, 12, { seeded: 8, lotSeed: 'x' }),
    ).toThrow(RangeError);
  });

  it('TASK-245a: keeps a format’s own option only while the division has that format', () => {
    const current = {
      format: 'double_elimination' as const,
      formatSettings: {
        pools: null,
        qualifiersPerPool: null,
        thirdPlace: false,
        grandFinalReset: 'single' as const,
      },
    };
    expect(mergeFormatSettings(current, { formatSettings: {} })).toEqual(current.formatSettings);
    expect(mergeFormatSettings(current, { format: 'single_elimination' })).toEqual({
      pools: null,
      qualifiersPerPool: null,
      thirdPlace: false,
    });
    // Standard seeding is the default and is never stored (an older app parses the division).
    expect(
      mergeFormatSettings(
        {
          format: 'single_elimination',
          formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
        },
        { formatSettings: { seeding: 'standard' } },
      ),
    ).not.toHaveProperty('seeding');
    expect(
      storedFormatSettings({
        pools: null,
        qualifiersPerPool: null,
        thirdPlace: false,
        seeding: 'usta',
      }),
    ).toMatchObject({ seeding: 'usta' });
  });
});

/*
 * ---------------------------------------------------------------------------
 * TASK-244i · `TRN-4`, `TRN-5`, `TRN-9` (PRD §12 q1365–q1368)
 * ---------------------------------------------------------------------------
 */

const SINGLES: DivisionInput = { ...DOUBLES, name: 'Open singles', entryKind: 'singles' };

/** The token the registration minted, from the notice it decided to send. */
function emailedToken(h: Harness): string {
  const notice = h.notifier.sent.find((sent) => sent.kind === 'partner_invited_email');
  if (notice?.kind !== 'partner_invited_email') throw new Error('no emailed invitation');
  return notice.token;
}

describe('the public browse and the ruleset picker (q1365)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.resolver.grantAll();
  });

  it('lists published tournaments soonest first, never a draft, and pages by cursor', async () => {
    const later = await openTournament(h);
    const sooner = await draft(h);
    await h.store.updateTournamentDraft(h.store.pool, sooner.id, {
      startsAt: new Date('2027-01-02T14:00:00.000Z'),
      endsAt: new Date('2027-01-02T22:00:00.000Z'),
    });
    await h.organizer.publish(actor(), sooner.id, NOW);
    const hidden = await draft(h);

    const all = TournamentBrowsePageSchema.parse(await h.reads.browse({}, {}));
    expect(all.items.map((item) => item.id)).toEqual([sooner.id, later.id]);
    expect(all.items.map((item) => item.id)).not.toContain(hidden.id);
    expect(all.items[0]?.organizerName).toBe('Olive');
    expect(all.nextCursor).toBeNull();

    const first = await h.reads.browse({ limit: 1 }, {});
    expect(first.items.map((item) => item.id)).toEqual([sooner.id]);
    expect(first.nextCursor).toBe(sooner.id);
    const second = await h.reads.browse({ limit: 1, cursor: first.nextCursor ?? '' }, {});
    expect(second.items.map((item) => item.id)).toEqual([later.id]);
    expect(second.nextCursor).toBeNull();

    // A draft's id as a cursor starts nothing.
    expect((await h.reads.browse({ cursor: hidden.id }, {})).items).toEqual([]);
  });

  it('narrows by open registration, region, dates, and the sport flag', async () => {
    const open = await openTournament(h);
    const published = await draft(h);
    await h.organizer.publish(actor(), published.id, NOW);

    expect((await h.reads.browse({ open: true }, {})).items.map((item) => item.id)).toEqual([
      open.id,
    ]);
    expect((await h.reads.browse({ region: 'PH' }, {})).items).toEqual([]);
    expect(
      (await h.reads.browse({ from: new Date('2027-02-01T00:00:00.000Z') }, {})).items,
    ).toEqual([]);
    expect(
      (await h.reads.browse({ to: new Date('2027-01-17T00:00:00.000Z') }, {})).items,
    ).toHaveLength(2);
    expect((await h.reads.browse({ sport: 'tennis' }, {})).items).toEqual([]);
    h.flags.delete('tournaments_pickleball');
    expect((await h.reads.browse({}, {})).items).toEqual([]);
  });

  it('offers only published rulesets, without their author', async () => {
    const rulesets = await h.reads.publishedRulesets('pickleball');
    expect(rulesets.map((row) => row.id)).toEqual([h.rulesetId]);
    expect(TournamentRulesetSummarySchema.parse(rulesets[0])).not.toHaveProperty('createdBy');
    expect(await h.reads.publishedRulesets('tennis')).toEqual([]);
  });
});

describe('a doubles partner invited by email (q1366)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.resolver.grantAll();
  });

  it('seals the address, stores only the token hash, and the invitee claims it once', async () => {
    const t = await openTournament(h);
    const entry = await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { partnerEmail: '  Ben@Example.com ' },
      NOW,
    );
    expect(entry.admission).toBe('pending_partner');
    const partner = entry.members.find((member) => member.role === 'partner');
    expect(partner).toMatchObject({
      userId: null,
      status: 'invited',
      displayName: TOURNAMENT_EMAIL_INVITEE_NAME,
    });
    expect(h.vault.sealed).toEqual([
      { field: 'tournament_entry_members.email', value: 'ben@example.com' },
    ]);
    const token = emailedToken(h);
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect([...h.store.inviteTokens.values()]).toEqual([inviteTokenHash(token)]);
    expect([...h.store.inviteTokens.values()]).not.toContain(token);

    const claimed = await h.registration.claim(entrant(BEN), t.id, token, NOW);
    expect(claimed).toMatchObject({ admission: 'confirmed', displayName: 'Ana / Ben' });
    expect(claimed.members.find((member) => member.role === 'partner')).toMatchObject({
      userId: BEN,
      status: 'accepted',
    });
    // The address and the token are gone with the claim.
    expect(h.store.inviteTokens.size).toBe(0);
    expect(h.store.inviteEmails.size).toBe(0);

    const reused = await rejection(async () => h.registration.claim(entrant(CY), t.id, token, NOW));
    expect(reused.reason).toBe('not_found');
    expect(h.notifier.kinds().filter((kind) => kind === 'entry_confirmed')).toEqual([
      'entry_confirmed',
    ]);
  });

  it('refuses a lapsed link, the captain, both partner fields, and a singles division', async () => {
    const t = await openTournament(h);
    await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { partnerEmail: 'b@x.io' },
      NOW,
    );
    const token = emailedToken(h);

    const own = await rejection(async () => h.registration.claim(entrant(ANA), t.id, token, NOW));
    expect(own.reason).toBe('partner_invalid');
    const later = new Date(NOW.getTime() + 1000 * HOUR);
    const lapsed = await rejection(async () =>
      h.registration.claim(entrant(BEN), t.id, token, later),
    );
    expect(lapsed.reason).toBe('invite_expired');
    expect(httpErrorOf(lapsed)).toBeInstanceOf(ConflictException);

    const both = await rejection(async () =>
      h.registration.register(
        entrant(CY),
        t.id,
        t.divisionId,
        { partnerUserId: DEE, partnerEmail: 'd@x.io' },
        NOW,
      ),
    );
    expect(both.reason).toBe('partner_invalid');

    const s = await openTournament(h, SINGLES);
    const singles = await rejection(async () =>
      h.registration.register(entrant(CY), s.id, s.divisionId, { partnerEmail: 'd@x.io' }, NOW),
    );
    expect(singles.reason).toBe('partner_invalid');
  });

  it('a token from another tournament is not found', async () => {
    const t = await openTournament(h);
    const other = await openTournament(h);
    await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { partnerEmail: 'b@x.io' },
      NOW,
    );
    const token = emailedToken(h);
    const refused = await rejection(async () =>
      h.registration.claim(entrant(BEN), other.id, token, NOW),
    );
    expect(refused.reason).toBe('not_found');
  });
});

describe('tournament notices are decided once, after the commit (q1368)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.resolver.grantAll();
  });

  it('announces the invitation, the confirmation, the draw and nothing twice', async () => {
    const t = await openTournament(h);
    const first = await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { partnerUserId: BEN },
      NOW,
    );
    const second = await h.registration.register(
      entrant(CY),
      t.id,
      t.divisionId,
      { partnerUserId: DEE },
      NOW,
    );
    await h.registration.answerPartner(entrant(BEN), t.id, first.id, true, NOW);
    await h.registration.answerPartner(entrant(DEE), t.id, second.id, true, NOW);
    // A second answer is refused, and decides nothing to announce.
    await rejection(async () =>
      h.registration.answerPartner(entrant(BEN), t.id, first.id, true, NOW),
    );
    await h.organizer.closeRegistration(actor(), t.id);
    await h.organizer.lockDraw(actor(), t.id, NOW);

    expect(h.notifier.kinds()).toEqual([
      'partner_invited',
      'partner_invited',
      'entry_confirmed',
      'entry_confirmed',
      'draw_published',
    ]);
  });

  it('offers a freed place to the waitlist and tells its captain', async () => {
    const t = await openTournament(h, { ...SINGLES, capacity: 2 });
    const a = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    await h.registration.register(entrant(BEN), t.id, t.divisionId, {}, NOW);
    const waiting = await h.registration.register(entrant(CY), t.id, t.divisionId, {}, NOW);
    expect(waiting.admission).toBe('waitlisted');
    await h.registration.withdraw(entrant(ANA), t.id, a.id, NOW);
    expect(h.notifier.sent.at(-1)).toEqual({
      kind: 'waitlist_offer',
      tournamentId: t.id,
      entryId: waiting.id,
    });
  });

  it('tells the players a tournament was cancelled', async () => {
    const t = await openTournament(h, SINGLES);
    await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    await h.organizer.cancel(actor(), t.id, 'Rain', NOW);
    expect(h.notifier.sent.at(-1)).toEqual({
      kind: 'cancelled',
      tournamentId: t.id,
      reason: 'Rain',
      refunded: false,
    });
  });
});

describe('divisions after the draft (q1367)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.resolver.grantAll();
  });

  it('deletes a draft division', async () => {
    const t = await draft(h);
    const view = await h.organizer.removeDivision(actor(), t.id, t.divisionId);
    expect(view.divisions).toEqual([]);
  });

  it('cancels a published division nobody holds a place in, and keeps one with entries', async () => {
    const t = await openTournament(h, SINGLES);
    const removed = await h.organizer.removeDivision(actor(), t.id, t.divisionId);
    expect(removed.divisions[0]?.status).toBe('cancelled');

    const busy = await openTournament(h, SINGLES);
    await h.registration.register(entrant(ANA), busy.id, busy.divisionId, {}, NOW);
    const refused = await rejection(async () =>
      h.organizer.removeDivision(actor(), busy.id, busy.divisionId),
    );
    expect(refused.reason).toBe('division_has_entries');
    expect(httpErrorOf(refused)).toBeInstanceOf(ConflictException);
  });

  it('lets a published division change its name and capacity only, never below the places held', async () => {
    const t = await openTournament(h, SINGLES);
    await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    await h.registration.register(entrant(BEN), t.id, t.divisionId, {}, NOW);

    const renamed = await h.organizer.updateDivision(actor(), t.id, t.divisionId, {
      name: 'Open singles A',
      capacity: 12,
    });
    expect(renamed.divisions[0]).toMatchObject({ name: 'Open singles A', capacity: 12 });

    const locked = await rejection(async () =>
      h.organizer.updateDivision(actor(), t.id, t.divisionId, { entryKind: 'doubles' }),
    );
    expect(locked.reason).toBe('division_locked');
    expect(locked.details).toMatchObject({ fields: ['entryKind'] });
    const fee = await rejection(async () =>
      h.organizer.updateDivision(actor(), t.id, t.divisionId, { entryFeeMinor: 500 }),
    );
    expect(fee.reason).toBe('division_locked');

    const below = await rejection(async () =>
      h.organizer.updateDivision(actor(), t.id, t.divisionId, { capacity: 1 }),
    );
    expect(below.reason).toBe('capacity_below_held');
    expect(httpErrorOf(below)).toBeInstanceOf(UnprocessableEntityException);
  });
});
