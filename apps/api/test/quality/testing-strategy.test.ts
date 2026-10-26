/**
 * PDD §18's testing strategy is an inventory, and this is the gate that keeps
 * it one (P57; CLAUDE.md, "Testing & quality gates").
 *
 * Every phase gate so far has had to answer the same question by hand — *which
 * of the scenarios the design document names does the repository actually
 * have?* — and answering it by reading is how a scenario goes missing. P35
 * could only say "two of PDD §18's load scenarios are unrun because their
 * subjects do not exist" because it happened to notice; nothing would have said
 * so, and nothing would say so at the next gate either.
 *
 * So the rule is the one `coverage-exclusions.test.ts` and
 * `requires-sweep.e2e.test.ts` already follow — the list is the point:
 *
 * > **Every scenario PDD §18 names, and every flow PRD §7 names, either
 * > resolves to a suite that exists and contains a test whose title says so, or
 * > appears here with a waiver naming the task that owns it.**
 *
 * Three things make it a gate rather than a comment:
 *
 * 1. **The documents are read, not restated.** Each entry's `phrase` must
 *    appear verbatim in the section it cites, and — the half that matters —
 *    once every declared phrase is removed from a §18 bullet, **nothing may be
 *    left of it** but punctuation. A scenario added to the design document is a
 *    failing test until somebody claims it or waives it.
 * 2. **A covering suite must exist and must contain the named title.** A suite
 *    that is renamed, or a test whose title is changed, stops covering what the
 *    table says it covers, and the table would go on saying it.
 * 3. **A waiver expires by itself.** It names the task that owns the scenario,
 *    and that task must still be open (`docs/tasks/pending/`). The prompt that
 *    completes TASK-059 does not have to remember this file: recording it in
 *    `docs/tasks/completed/` and closing its line fails this test until the load
 *    run it promised is here.
 *
 * What this file does **not** do is run any of them. It is an inventory check,
 * which is why it is a fast unit test and not an `.e2e.` one.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = join(process.cwd(), '..', '..');
const PDD = join(REPO_ROOT, 'docs', 'JEIGER_PDD.md');
const PRD = join(REPO_ROOT, 'docs', 'JEIGER_PRD.md');
// An open task is a file here since TASK-169b (`Pending_Tasks.md` is an index).
const PENDING_DIR = join(REPO_ROOT, 'docs', 'tasks', 'pending');

/** A suite that covers a scenario, and the test title that says it does. */
interface Covering {
  /** Repository-relative, because three of them are not in `apps/api`. */
  readonly file: string;
  /** A string that must appear in that file — a `describe`/`it` title. */
  readonly title: string;
}

/**
 * Why a scenario the design documents name has no suite yet.
 *
 * A waiver is a promise with an address: `owner` is the task that owns the
 * scenario and must still be open, and `why` says what does not exist yet.
 * There is no "wontfix" reason on purpose — a scenario the platform decides not
 * to test is a change to PDD §18, not an entry here.
 */
interface Waiver {
  readonly owner: `TASK-${string}`;
  readonly why: string;
}

interface Scenario {
  /** Which §18 bullet, or which PRD §7 flow. */
  readonly group: Group;
  /** Verbatim from the cited document. */
  readonly phrase: string;
  readonly covered: readonly Covering[] | Waiver;
}

type Group = 'Unit' | 'Integration' | 'Load' | 'Contract' | 'E2E' | 'Key user flows';

const isWaiver = (covered: Scenario['covered']): covered is Waiver =>
  !Array.isArray(covered) && typeof (covered as Waiver).owner === 'string';

/**
 * PDD §18, bullet by bullet, plus PRD §7's three key user flows.
 *
 * The `phrase` column is the document's own wording; the `covered` column is
 * this repository's answer to it.
 */
const SCENARIOS: readonly Scenario[] = [
  // ── §18 Unit ──────────────────────────────────────────────────────────────
  {
    group: 'Unit',
    phrase: 'apportionment engine',
    covered: [
      {
        file: 'apps/api/test/modules/costshare/apportion.property.test.ts',
        title: 'property 1 — shares sum to 100% (PDD §8.3)',
      },
    ],
  },
  {
    group: 'Unit',
    phrase: 'entitlement resolver',
    covered: [
      {
        file: 'apps/api/test/modules/entitlement/entitlement-resolver.test.ts',
        title: 'EntitlementResolver — every deny reason',
      },
      {
        file: 'apps/api/test/modules/entitlement/entitlement-resolver.test.ts',
        title: 'EntitlementResolver — the order is the contract',
      },
    ],
  },
  {
    group: 'Unit',
    phrase: 'fee resolver',
    covered: [
      { file: 'apps/api/test/modules/commerce/fee-resolver.test.ts', title: 'FeeResolverService' },
    ],
  },
  {
    group: 'Unit',
    phrase: 'state machines (property-based tests for sum = 100% and round bounds)',
    covered: [
      {
        file: 'apps/api/test/modules/costshare/state-machines.test.ts',
        title: 'the event machine — every (state × trigger), PDD §8.1',
      },
      {
        file: 'apps/api/test/modules/costshare/state-machines.test.ts',
        title: 'the participant machine — every (status × trigger), PDD §8.2',
      },
      {
        file: 'apps/api/test/modules/costshare/state-machines.test.ts',
        title: 'refuses a round outside 1..max and a max below one',
      },
      {
        file: 'apps/api/test/modules/costshare/apportion.property.test.ts',
        title: 'property 2 — steps are respected (costshare.pct_steps)',
      },
    ],
  },

  // ── §18 Integration ───────────────────────────────────────────────────────
  {
    group: 'Integration',
    phrase: 'invitation form flow with token expiry',
    covered: [
      {
        file: 'apps/api/test/integration/invitation.integration.test.ts',
        title: 'expired token → 410',
      },
      { file: 'apps/api/test/integration/invitation.integration.test.ts', title: 'reuse → 409' },
      {
        file: 'apps/api/test/integration/invitation.integration.test.ts',
        title: 'forged token → 404',
      },
    ],
  },
  {
    group: 'Integration',
    phrase: 'counter-proposal loop to max rounds',
    covered: [
      {
        file: 'apps/api/test/integration/proposal-rounds.integration.test.ts',
        title:
          'runs the loop to max rounds: rejected rounds, new links, then Rejected and Cancelled',
      },
      {
        file: 'apps/api/test/integration/proposal-rounds.integration.test.ts',
        title: 'lapses a due round through the round-expiry path',
      },
    ],
  },
  {
    group: 'Integration',
    phrase: 'RPS commit-reveal with forged reveals',
    covered: [
      {
        file: 'apps/api/test/integration/rps.integration.test.ts',
        title: 'is refused, leaves the column null, is logged, and does not spend the commit',
      },
      {
        file: 'apps/api/test/integration/rps.integration.test.ts',
        title: 'forfeits the window to the player who picked, and binds the cost share',
      },
      {
        file: 'apps/api/test/integration/rps.integration.test.ts',
        title: 'confirms the event on FIFTY_FIFTY rather than forfeiting an unplayable window',
      },
      {
        file: 'apps/api/test/integration/rps.integration.test.ts',
        title: 'reads back a whole match in order, with no gaps',
      },
    ],
  },
  {
    group: 'Integration',
    phrase: 'settlement with Stripe test mode',
    // P77 · TASK-077a: the cost-share settlement PDD §18 means — charging the agreed
    // payer at the agreed time and paying the venue — against `FakeStripeGateway`
    // with Stripe's real webhook signature (this repository has no test keys, q476).
    covered: [
      {
        file: 'apps/api/test/integration/settlements.integration.test.ts',
        title:
          'charges the loser off-session and pays the venue after the event, net of both commissions',
      },
      {
        file: 'apps/api/test/integration/settlements.integration.test.ts',
        title:
          'delays the charge to a day before the start, refuses early or stale jobs, and moves with the event',
      },
      {
        file: 'apps/api/test/integration/settlements.integration.test.ts',
        title:
          'holds the payout and files a case; a won dispute reinstates the charge and the payout runs',
      },
    ],
  },

  // ── §18 Load ──────────────────────────────────────────────────────────────
  {
    group: 'Load',
    phrase: 'masonry feed pagination at 10× expected traffic',
    covered: [
      { file: 'apps/api/test/load/masonry-pagination.k6.js', title: 'masonry_next_page_ms' },
      { file: 'docs/quality/phase1-load.md', title: '## The 10× run' },
    ],
  },
  {
    group: 'Load',
    phrase: '1,000 concurrent Colyseus rooms',
    // P59: the harness forks the real room server and plays 1,000 matches at
    // once; the result it produced is `apps/game/load/RESULTS.md`.
    covered: [
      {
        file: 'apps/game/load/rooms.load.ts',
        title: 'The 1,000-concurrent-rooms load harness',
      },
    ],
  },
  {
    group: 'Load',
    phrase: 'notification burst on cycle open',
    // P60: every fixture game's first window opened at once through the real
    // `openNextCycle`, with the notification queues' drain measured beside it;
    // the run is `docs/perf/rps-cycle-burst.md`.
    covered: [
      {
        file: 'apps/api/test/load/rps-cycle-burst.k6.js',
        title: 'The notification burst on cycle open',
      },
      {
        file: 'apps/api/test/load/rps-burst-drain.mjs',
        title: 'The notification half of the cycle-open burst',
      },
    ],
  },

  // ── §18 Contract ──────────────────────────────────────────────────────────
  {
    group: 'Contract',
    phrase: 'OpenAPI schema tests for public API tiers',
    covered: [
      {
        file: 'apps/api/test/contract/openapi-contract.e2e.test.ts',
        title: 'matches the committed surface digest',
      },
      {
        file: 'apps/api/test/contract/openapi-contract.e2e.test.ts',
        title: 'the published OpenAPI contract',
      },
    ],
  },

  // ── §18 E2E ───────────────────────────────────────────────────────────────
  {
    group: 'E2E',
    phrase: 'Playwright (web) and Detox (mobile) for product → Date Event → RPS → confirmed',
    // P62: two Playwright browsers send the challenge, accept it, join the
    // room and play a best-of-three to the sheet that names who pays. P63: a
    // Detox phone signs in, is handed the challenge push, opens Play, joins the
    // room and commits a pick. P75: the whole flow once, in the step-3 pilot
    // (edge headers, verified daters, the match rule on) — match → Date Event
    // with a product Theme → RPS → Confirmed → venue booking → Share Date.
    covered: [
      {
        file: 'apps/web/e2e/date-journey.spec.ts',
        title:
          'match → Date Event with a product Theme → RPS → Confirmed → venue booking → Share Date',
      },
      {
        file: 'apps/web/e2e/play.spec.ts',
        title: 'two browsers play a best-of-three to a result; reduced motion draws the 2D arena',
      },
      {
        file: 'apps/mobile/e2e/play.test.ts',
        title: 'a simulated challenge push opens Play, joins the room and commits a pick',
      },
    ],
  },

  // ── PRD §7, the key user flows ────────────────────────────────────────────
  {
    group: 'Key user flows',
    phrase: 'Product → Date Event → RPS → Confirmed',
    // Step 7 (settlement) is P77's: its API runs in the §18 row above
    // ("settlement with Stripe test mode"); the web journey reaches it in TASK-077b.
    covered: [
      {
        file: 'apps/web/e2e/date-journey.spec.ts',
        title: 'PRD §7.1 in the step-3 pilot (P75)',
      },
      {
        file: 'apps/web/e2e/play.spec.ts',
        title: 'two browsers play a best-of-three to a result; reduced motion draws the 2D arena',
      },
      {
        file: 'apps/api/test/integration/rps-challenge.integration.test.ts',
        title: 'PRD §7.1 steps 1–6',
      },
      {
        file: 'apps/mobile/e2e/play.test.ts',
        title: 'PRD §7.1 on the phone — push → Play → commit (P63)',
      },
    ],
  },
  {
    group: 'Key user flows',
    phrase: 'Product → Meetup Event → Counter-proposal loop',
    covered: [
      {
        file: 'apps/web/e2e/meetup-journey.spec.ts',
        title:
          'product card → Meetup Event → two participants → approve, counter, reject, counter, approve → Confirmed',
      },
      {
        file: 'apps/mobile/e2e/meetup-journey.test.ts',
        title: 'a participant counter-proposes on a Meetup and the organizer approves it',
      },
    ],
  },
  {
    group: 'Key user flows',
    phrase: 'Business onboarding to venue',
    covered: [
      {
        file: 'apps/business/e2e/claim-to-masonry.spec.ts',
        title: 'claim → add product → mark venue-capable → both are publicly visible',
      },
      {
        file: 'apps/business/e2e/venue-bookings.spec.ts',
        title: 'the request appears, the venue accepts, and the organizer is told',
      },
    ],
  },
];

/** The section of a markdown document between one heading and the next. */
const section = (path: string, heading: string): string => {
  const text = readFileSync(path, 'utf8');
  const start = text.indexOf(heading);
  expect(start, `${path} has no heading ${heading}`).toBeGreaterThanOrEqual(0);
  const level = heading.slice(0, heading.indexOf(' '));
  const rest = text.slice(start + heading.length);
  const next = rest.search(new RegExp(`^${level} `, 'm'));
  return next === -1 ? rest : rest.slice(0, next);
};

const pdd18 = (): string => section(PDD, '## 18. Testing Strategy');

/** The `- **Load:** …` line of §18, without its label. */
const bulletFor = (group: Exclude<Group, 'Key user flows'>): string => {
  const line = pdd18()
    .split('\n')
    .find((candidate) => candidate.startsWith(`- **${group}:**`));
  expect(line, `PDD §18 has no **${group}:** bullet`).toBeDefined();
  return (line ?? '').slice(`- **${group}:**`.length);
};

const PDD_GROUPS = ['Unit', 'Integration', 'Load', 'Contract', 'E2E'] as const;

describe('PDD §18 — every scenario the design document names is claimed', () => {
  it.each(PDD_GROUPS)('%s: each declared phrase appears in the bullet verbatim', (group) => {
    const bullet = bulletFor(group);
    for (const scenario of SCENARIOS.filter((entry) => entry.group === group)) {
      expect(bullet, `PDD §18 **${group}:** does not contain “${scenario.phrase}”`).toContain(
        scenario.phrase,
      );
    }
  });

  /**
   * The half that catches an addition rather than a drift. Remove every phrase
   * this file claims from the bullet; what is left must be punctuation. A new
   * scenario in §18 survives the subtraction and fails here.
   */
  it.each(PDD_GROUPS)('%s: nothing is left of the bullet once every claim is removed', (group) => {
    let remainder = bulletFor(group);
    for (const scenario of SCENARIOS.filter((entry) => entry.group === group)) {
      remainder = remainder.replace(scenario.phrase, '');
    }
    const leftover = remainder.replace(/[\s;,.()%=]/g, '');
    expect(
      leftover,
      `PDD §18 **${group}:** names something no entry in SCENARIOS claims: “${remainder.trim()}”`,
    ).toBe('');
  });

  it('claims something for all five bullets', () => {
    for (const group of PDD_GROUPS) {
      expect(
        SCENARIOS.filter((entry) => entry.group === group).length,
        `no scenario claims PDD §18 **${group}:**`,
      ).toBeGreaterThan(0);
    }
  });
});

describe('PRD §7 — every key user flow has a journey or an owner', () => {
  /**
   * The PRD's own headings, so a fourth flow is a failing test. `### 7.1 …`
   * through `### 7.n …`, with the number stripped: the table above names the
   * flow, not its position.
   */
  const flows = (): string[] =>
    [...section(PRD, '## 7. Key User Flows').matchAll(/^### 7\.\d+ (.+)$/gm)].map((match) =>
      (match[1] ?? '').trim(),
    );

  it('finds the three flows PRD §7 declares', () => {
    expect(flows().length).toBeGreaterThanOrEqual(3);
  });

  it('claims every one of them', () => {
    const claimed = SCENARIOS.filter((entry) => entry.group === 'Key user flows').map(
      (entry) => entry.phrase,
    );
    for (const flow of flows()) {
      expect(
        claimed.some((phrase) => flow.startsWith(phrase)),
        `PRD §7 flow “${flow}” is claimed by no entry in SCENARIOS`,
      ).toBe(true);
    }
  });

  it('claims nothing PRD §7 does not declare', () => {
    const declared = flows();
    for (const scenario of SCENARIOS.filter((entry) => entry.group === 'Key user flows')) {
      expect(
        declared.some((flow) => flow.startsWith(scenario.phrase)),
        `SCENARIOS claims “${scenario.phrase}”, which is not a PRD §7 flow`,
      ).toBe(true);
    }
  });
});

describe('the covering suites exist and say what the table says they say', () => {
  const covered = SCENARIOS.filter((entry) => !isWaiver(entry.covered));

  it.each(covered.map((entry) => [entry.phrase, entry] as const))('%s', (_phrase, scenario) => {
    for (const { file, title } of scenario.covered as readonly Covering[]) {
      const path = join(REPO_ROOT, file);
      expect(existsSync(path), `${file} does not exist`).toBe(true);
      expect(readFileSync(path, 'utf8'), `${file} contains no “${title}”`).toContain(title);
    }
  });
});

describe('every waiver names a task that is still open', () => {
  const waived = SCENARIOS.filter((entry) => isWaiver(entry.covered));

  it('each waiver says why — and the scenario list is still there to be waived from', () => {
    // P77 · TASK-077a closed the last waiver (settlement with Stripe test mode), so an
    // empty waiver list is now the passing state. What this guards instead is the
    // list the waivers are drawn from: a refactor that emptied SCENARIOS would
    // otherwise leave every assertion in this file vacuously true.
    expect(SCENARIOS.length).toBeGreaterThan(10);
    for (const scenario of waived) {
      expect((scenario.covered as Waiver).why.length, scenario.phrase).toBeGreaterThan(40);
    }
  });

  it('names an open task for every waiver', () => {
    for (const scenario of waived) {
      const waiver = scenario.covered as Waiver;
      const file = join(PENDING_DIR, `${waiver.owner}.md`);
      expect(
        existsSync(file) ? readFileSync(file, 'utf8') : '',
        `${waiver.owner} is not an open task in docs/tasks/pending/, so the waiver for “${scenario.phrase}” has expired: build it, or move the waiver to the task that now owns it`,
      ).toContain(`- [ ] ${waiver.owner} ·`);
    }
  });
});
