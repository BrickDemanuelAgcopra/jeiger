/**
 * Plans, the wallet, support and organizer verification on the phone — the
 * reads, the words and the paths (TASK-094i · `PLAN-1`, `PAY-1`, `PAY-2`,
 * `VER-2`; feature map §28–§30, §39).
 *
 * The reads are parsed with the wire schemas and send what the API expects;
 * every catalogue value (plan control, subscription status, ledger reason, lot
 * source, support status, verification status) has a sentence; a date the
 * organizer form reads is a calendar date or nothing; and every path these
 * screens and the notices that open them name has a screen file (q687).
 */

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  CONSUMABLE_KINDS,
  consumablePacksByKind,
  organizerVerificationStanding,
  OrganizerVerificationListSchema,
  OrganizerVerificationSchema,
  PLANS_PATH,
  plansPath,
  PublicPlanListSchema,
  SUBSCRIPTION_STATUSES,
  SupportRequestListSchema,
  SupportRequestSchema,
  VERIFICATION_DEEP_LINK,
  VERIFICATION_STATUSES,
  WALLET_LEDGER_REASONS,
  WALLET_LOT_SOURCES,
  type OrganizerVerification,
  type StorePlanControl,
  type SupportRequest,
} from '@jeiger/contracts';

import { consumerPlans } from '@/lib/api/plans';
import { fileSupportRequest, mySupportRequests } from '@/lib/api/support';
import { myOrganizerVerifications, submitOrganizerVerification } from '@/lib/api/verification';
import {
  adPromptOf,
  highlightedPlanOf,
  planControlSentence,
  SUBSCRIPTION_STATUS_WORDS,
} from '@/lib/billing/plan-copy';
import { pathFromDeepLink } from '@/lib/deep-links';
import {
  allowanceSentence,
  expiryOf,
  KIND_WORDS,
  ledgerSentence,
  lotSentence,
  ORGANIZER_STATUS_WORDS,
  standingSentence,
  SUPPORT_COPY,
  SUPPORT_STATUS_WORDS,
  supportRefusalSentence,
  supportTimesSentence,
} from '@/lib/settings-copy';

const APP = join(__dirname, '..', 'app');
const ID = (n: number): string => `9a949494-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeEach(() => mockApi.mockReset());

describe('the reads', () => {
  it('asks for the consumer plans and parses them with the wire schema', async () => {
    mockApi.mockResolvedValueOnce([]);
    await consumerPlans();
    expect(mockApi).toHaveBeenCalledWith(
      { path: '/plans?audience=consumer' },
      PublicPlanListSchema,
    );
  });

  it('lists and files support requests, checking the words before sending', async () => {
    mockApi.mockResolvedValueOnce({ items: [] });
    expect(await mySupportRequests()).toEqual([]);
    expect(mockApi).toHaveBeenLastCalledWith(
      { path: '/me/support-requests' },
      SupportRequestListSchema,
    );

    mockApi.mockResolvedValueOnce({});
    await fileSupportRequest({ subject: '  Can’t log in  ', body: 'The code never arrives.' });
    expect(mockApi).toHaveBeenLastCalledWith(
      {
        method: 'POST',
        path: '/me/support-requests',
        body: { subject: 'Can’t log in', body: 'The code never arrives.' },
      },
      SupportRequestSchema,
    );

    mockApi.mockClear();
    await expect(fileSupportRequest({ subject: 'Hi', body: 'short' })).rejects.toThrow();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it('reads and files organizer verification, naming media by id and no kind', async () => {
    mockApi.mockResolvedValueOnce([]);
    await myOrganizerVerifications();
    expect(mockApi).toHaveBeenLastCalledWith(
      { path: '/me/verification/organizer' },
      OrganizerVerificationListSchema,
    );

    mockApi.mockResolvedValueOnce({});
    await submitOrganizerVerification({
      documentMediaIds: [ID(1), ID(2)],
      reference: 'CH-1234',
      expiresAt: '2027-01-31T23:59:59.000Z',
    });
    expect(mockApi).toHaveBeenLastCalledWith(
      {
        method: 'POST',
        path: '/me/verification/organizer',
        body: {
          documentMediaIds: [ID(1), ID(2)],
          reference: 'CH-1234',
          expiresAt: '2027-01-31T23:59:59.000Z',
        },
      },
      OrganizerVerificationSchema,
    );

    mockApi.mockClear();
    // More than the schema's bound is refused before anything is sent.
    await expect(
      submitOrganizerVerification({
        documentMediaIds: Array.from({ length: 11 }, (_, index) => ID(index + 1)),
      }),
    ).rejects.toThrow();
    expect(mockApi).not.toHaveBeenCalled();
  });
});

describe('the words', () => {
  it('words every plan control, and only the buttons have no sentence', () => {
    const controls: StorePlanControl[] = [
      'current',
      'free',
      'included',
      'held',
      'subscribe',
      'buy',
      'change_in_store',
      'managed_on_web',
      'managed_elsewhere',
      'not_in_store',
      'sign_in',
    ];
    for (const control of controls) {
      const sentence = planControlSentence(control, 'apple');
      if (control === 'subscribe' || control === 'buy' || control === 'sign_in') {
        expect(sentence).toBeNull();
      } else {
        expect(sentence).toMatch(/\w/u);
      }
    }
    expect(planControlSentence('managed_elsewhere', 'google')).toContain('Google Play');
    // No sentence points a buyer at another way to pay (store rules).
    expect(planControlSentence('not_in_store', undefined)).not.toMatch(/web|site|card/iu);
  });

  it('has a word for every subscription, support and verification status', () => {
    for (const status of SUBSCRIPTION_STATUSES)
      expect(SUBSCRIPTION_STATUS_WORDS[status]).toBeTruthy();
    for (const status of ['open', 'in_progress', 'closed'] as const) {
      expect(SUPPORT_STATUS_WORDS[status]).toBeTruthy();
    }
    for (const status of VERIFICATION_STATUSES) expect(ORGANIZER_STATUS_WORDS[status]).toBeTruthy();
    for (const kind of CONSUMABLE_KINDS) expect(KIND_WORDS[kind]).toBeTruthy();
  });

  it('words every ledger reason and lot source, with the sign of the change', () => {
    for (const reason of WALLET_LEDGER_REASONS) {
      const sentence = ledgerSentence({
        reason,
        kind: 'note',
        delta: reason === 'spend' ? -1 : 2,
        balanceAfter: 4,
        createdAt: '2026-09-27T10:00:00.000Z',
      });
      expect(sentence).toContain('Notes');
      expect(sentence).toContain(reason === 'spend' ? '-1' : '+2');
    }
    for (const source of WALLET_LOT_SOURCES) {
      expect(lotSentence({ source, remaining: 3, expiresAt: null })).toMatch(
        /^3 .+, never expire$/u,
      );
      expect(lotSentence({ source, remaining: 3, expiresAt: '2026-10-05T00:00:00.000Z' })).toMatch(
        /^3 .+, expire /u,
      );
    }
  });

  it('never says a bare zero for an allowance', () => {
    expect(allowanceSentence({ kind: 'none' })).toBe('Your plan includes none each week.');
    expect(allowanceSentence({ kind: 'unlimited' })).toMatch(/unlimited/u);
    expect(allowanceSentence({ kind: 'weekly', count: 3, resetsAt: null })).toBe(
      'Your plan includes 3 a week.',
    );
  });

  it('names the two refusals a filing expects, and leaves the rest to the API', () => {
    expect(supportRefusalSentence('flag')).toBe(SUPPORT_COPY.refusedFlag);
    expect(supportRefusalSentence('too_many_open')).toBe(SUPPORT_COPY.refusedTooMany);
    expect(supportRefusalSentence('internal_error')).toBeNull();
  });

  it('promises an answer time only where the queue has one and the request is open', () => {
    const request = (overrides: Partial<SupportRequest>): SupportRequest => ({
      id: ID(1),
      subject: 'Help',
      body: 'Please help me.',
      tier: 'standard',
      status: 'open',
      dueAt: null,
      createdAt: '2026-09-27T10:00:00.000Z',
      updatedAt: '2026-09-27T10:00:00.000Z',
      closedAt: null,
      ...overrides,
    });
    expect(supportTimesSentence(request({}))).not.toContain('aim');
    expect(supportTimesSentence(request({ dueAt: '2026-09-28T10:00:00.000Z' }))).toContain('aim');
    expect(
      supportTimesSentence(request({ dueAt: '2026-09-28T10:00:00.000Z', status: 'closed' })),
    ).not.toContain('aim');
  });

  it('words each organizer standing', () => {
    const row = (overrides: Partial<OrganizerVerification>): OrganizerVerification => ({
      id: ID(1),
      subjectType: 'user',
      subjectId: ID(2),
      kind: 'organizer',
      status: 'approved',
      documentMediaIds: [ID(3)],
      reference: null,
      note: null,
      decidedAt: null,
      expiresAt: null,
      createdAt: '2026-09-27T10:00:00.000Z',
      ...overrides,
    });
    expect(standingSentence({ state: 'none', latest: null, canSubmit: true })).toMatch(
      /not asked/u,
    );
    expect(
      standingSentence({
        state: 'approved',
        latest: row({ expiresAt: '2027-01-31T23:59:59.000Z' }),
        canSubmit: true,
      }),
    ).toMatch(/Valid until/u);
    for (const state of ['pending', 'rejected', 'expired'] as const) {
      expect(
        standingSentence({ state, latest: row({ status: 'pending' }), canSubmit: false }),
      ).toMatch(/\w/u);
    }
  });
});

describe('the organizer expiry field', () => {
  it('is nothing when empty, the end of a real day otherwise, and refuses the rest', () => {
    expect(expiryOf('  ')).toBeNull();
    expect(expiryOf('2027-01-31')).toBe('2027-01-31T23:59:59.000Z');
    expect(expiryOf('2027-02-31')).toBe(false);
    expect(expiryOf('31/01/2027')).toBe(false);
    expect(expiryOf('not a date:00Z')).toBe(false);
  });
});

describe('the query values', () => {
  it('keeps a plan id and a prompt id of the right shape and drops anything else', () => {
    expect(highlightedPlanOf(ID(1))).toBe(ID(1));
    expect(highlightedPlanOf('premium')).toBeUndefined();
    expect(highlightedPlanOf([ID(1)])).toBeUndefined();
    expect(adPromptOf('ZyXwVuTsRqPoNmLkJiHgFe')).toBe('ZyXwVuTsRqPoNmLkJiHgFe');
    expect(adPromptOf('<script>')).toBeUndefined();
  });
});

describe('every path these screens and notices name has a screen file (q687)', () => {
  const file = (...segments: string[]) => existsSync(join(APP, ...segments));

  it('the plan screen, and the old purchases path that now redirects to it', () => {
    expect(plansPath({ planId: ID(1) }).split('?')[0]).toBe(PLANS_PATH);
    expect(pathFromDeepLink(plansPath({ planId: ID(1) }))).toBe(plansPath({ planId: ID(1) }));
    expect(file('plans.tsx')).toBe(true);
    expect(file('settings', 'purchases.tsx')).toBe(true);
  });

  it('the wallet, support, and both verification screens', () => {
    expect(file('settings', 'wallet.tsx')).toBe(true);
    expect(file('settings', 'support.tsx')).toBe(true);
    // Every verification notice deep-links here; the move to a folder kept it.
    expect(pathFromDeepLink(VERIFICATION_DEEP_LINK)).toBe('/settings/verification');
    expect(file('settings', 'verification', 'index.tsx')).toBe(true);
    expect(file('settings', 'verification.tsx')).toBe(false);
    expect(file('settings', 'verification', 'organizer.tsx')).toBe(true);
  });
});

describe('what the phone runs, it runs without ES2023’s copy methods (Hermes)', () => {
  // Hermes has no `toSorted`, `toReversed`, `toSpliced` or `with`, and Node
  // does — so a contracts rule that uses one passes every Jest test and throws
  // "undefined is not a function" on a device. TASK-094i's first Detox run
  // crashed the organizer screen exactly that way. The methods are removed for
  // the duration of each call, which is the device's situation.
  const METHODS = ['toSorted', 'toReversed', 'toSpliced', 'with'] as const;
  function asOnHermes<T>(run: () => T): T {
    const prototype = Array.prototype as unknown as Record<string, unknown>;
    const saved = METHODS.map((name) => [name, prototype[name]] as const);
    for (const name of METHODS) delete prototype[name];
    try {
      return run();
    } finally {
      for (const [name, value] of saved) prototype[name] = value;
    }
  }

  it('decides the organizer standing, newest request first', () => {
    const row = (id: number, createdAt: string, status: 'pending' | 'rejected') =>
      ({
        id: ID(id),
        subjectType: 'user',
        subjectId: ID(9),
        kind: 'organizer',
        status,
        documentMediaIds: [ID(8)],
        reference: null,
        note: null,
        decidedAt: null,
        expiresAt: null,
        createdAt,
      }) as OrganizerVerification;
    const rows = [
      row(1, '2026-09-01T00:00:00.000Z', 'rejected'),
      row(2, '2026-09-20T00:00:00.000Z', 'pending'),
    ];
    const standing = asOnHermes(() => organizerVerificationStanding(rows, new Date()));
    expect(standing.state).toBe('pending');
    expect(standing.latest?.id).toBe(ID(2));
  });

  it('groups the store’s packs', () => {
    const grouped = asOnHermes(() =>
      consumablePacksByKind(
        [
          { sku: 'b', kind: 'note' as const, quantity: 20 },
          { sku: 'a', kind: 'note' as const, quantity: 5 },
        ],
        (pack) => pack.sku,
      ),
    );
    expect(grouped[0]?.packs.map((pack) => pack.sku)).toEqual(['a', 'b']);
  });
});
