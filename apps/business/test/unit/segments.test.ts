/**
 * Saved segments and campaigns, from the organizer console (P100k ·
 * TASK-100k over P100e; `NET-1`'s "member segmentation & campaigns", `NOT-1`;
 * ADR-140).
 *
 * Two seams are pinned. **The builder's translation** (`lib/segment-form.ts`):
 * the boxes become rules only through the contracts' `SegmentRuleSchema`, in
 * the contracts' order, never a rule the subject does not answer, and a
 * refusal at a wire position comes back on the fieldset of the rule that was
 * there. **The actions** (`segment.actions.ts`, the composers' `segment`
 * audience): each subject is asked its own `permission.group.broadcast`
 * before any call, both-or-neither names nobody, a change or a delete of
 * another subject's segment is refused before it is sent, and a campaign is a
 * broadcast whose audience is `{ kind: 'segment', segmentId }`.
 */

import {
  SEGMENT_RULE_KINDS,
  SEGMENT_RULES_BY_SUBJECT,
  SegmentRulesSchema,
  segmentRulesProblems,
  type SegmentRule,
  type SegmentRuleKind,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SegmentDraft } from '@/lib/segment-form';

const apiFetch = vi.fn();
const revalidatePath = vi.fn();
const requireGroupPermission = vi.fn();
const requireNetworkPermission = vi.fn();

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => undefined,
}));
vi.mock('@/lib/server/bff', () => ({
  forwardedFromHeaders: async () => ({}),
  forwardedFrom: () => ({}),
}));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/memberships', () => ({
  requireMembership: async () => ({ ok: false, reason: 'not_a_member' }),
  membership: async () => undefined,
}));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/groups', () => ({
  requireGroupPermission: (...args: unknown[]) => requireGroupPermission(...args),
}));
vi.mock('@/lib/server/networks', () => ({
  requireNetworkPermission: (...args: unknown[]) => requireNetworkPermission(...args),
}));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const form = await import('@/lib/segment-form');
const actions = await import('@/actions/segment.actions');
const { sendGroupBroadcastAction, sendNetworkBroadcastAction } =
  await import('@/actions/broadcast.actions');
const { ApiError } = await import('@/lib/server/api-client');

const GROUP = '44444444-2222-4333-8444-666666666666';
const NETWORK = '11111111-2222-4333-8444-555555555555';
const OTHER_GROUP = '33333333-2222-4333-8444-666666666666';
const SEGMENT = '66666666-6666-4666-8666-666666666666';
const EVENT = '77777777-7777-4777-8777-777777777777';
const SENT = '55555555-5555-4555-8555-555555555555';
const KEY = 'b4f6a1c2-0d3e-4f5a-9b8c-7d6e5f4a3b2c';
const NOW = '2026-10-01T10:00:00.000Z';

function formOf(fields: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  data.set('csrf', 'c');
  for (const [name, value] of Object.entries(fields)) {
    for (const one of typeof value === 'string' ? [value] : value) data.append(name, one);
  }
  return data;
}

const segmentView = (subjectType: 'group' | 'network', subjectId: string) => ({
  id: SEGMENT,
  subjectType,
  subjectId,
  name: 'New this month',
  rules: [{ kind: 'joined_within', days: 30 }],
  createdAt: NOW,
  updatedAt: NOW,
});

beforeEach(() => {
  apiFetch.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  requireGroupPermission.mockReset();
  requireGroupPermission.mockResolvedValue({ ok: true, token: 'token', group: {} });
  requireNetworkPermission.mockReset();
  requireNetworkPermission.mockResolvedValue({ ok: true, token: 'token', network: {} });
});

/* -------------------------------------------------------------- the form */

/** Every non-empty subset of a list, for the sweep below. */
function subsets<T>(list: readonly T[]): T[][] {
  return Array.from({ length: 2 ** list.length - 1 }, (_, index) =>
    list.filter((__, bit) => ((index + 1) >> bit) & 1),
  );
}

const FILLED: SegmentDraft = {
  kinds: [],
  groupIds: [OTHER_GROUP],
  joinedDays: '30',
  attendedDays: '90',
  eventId: EVENT,
  statuses: ['going', 'waitlist'],
  interests: ['hiking'],
};

describe('the builder’s rules', () => {
  it('builds, for every subject and every set of ticked rules, a definition the API parses and the subject answers', () => {
    for (const subjectType of ['group', 'network'] as const) {
      for (const kinds of subsets<SegmentRuleKind>(SEGMENT_RULE_KINDS)) {
        const built = form.rulesOfDraft(subjectType, { ...FILLED, kinds });
        const answered = kinds.filter((kind) =>
          (SEGMENT_RULES_BY_SUBJECT[subjectType] as readonly string[]).includes(kind),
        );
        if (answered.length === 0) {
          expect(built.ok).toBe(false);
          continue;
        }
        expect(built.ok, `${subjectType} ${kinds.join(',')}`).toBe(true);
        if (!built.ok) continue;
        expect(SegmentRulesSchema.safeParse(built.rules).success).toBe(true);
        expect(segmentRulesProblems(subjectType, built.rules)).toEqual([]);
        // In the contracts' order, and only what the subject answers.
        expect(built.rules.map((rule) => rule.kind)).toEqual(
          SEGMENT_RULE_KINDS.filter((kind) => answered.includes(kind)),
        );
      }
    }
  });

  it('never sends a group’s segment the network-only `group` rule', () => {
    const built = form.rulesOfDraft('group', { ...FILLED, kinds: ['group', 'joined_within'] });
    expect(built).toEqual({ ok: true, rules: [{ kind: 'joined_within', days: 30 }] });
    expect(form.builderKinds('group')).not.toContain('group');
    expect(form.builderKinds('network')).toContain('group');
  });

  it('refuses a ticked rule left unfinished beside that rule, and an empty definition on `rules`', () => {
    for (const days of ['', '0', '1.5', '-3', '3651', 'thirty']) {
      expect(
        form.rulesOfDraft('group', { ...FILLED, kinds: ['joined_within'], joinedDays: days }),
        days,
      ).toMatchObject({ ok: false, fieldErrors: [{ path: 'rule.joined_within' }] });
    }
    expect(
      form.rulesOfDraft('network', {
        ...FILLED,
        kinds: ['group', 'topics'],
        groupIds: [],
        interests: [],
      }),
    ).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'rule.group' }, { path: 'rule.topics' }],
    });
    expect(
      form.rulesOfDraft('group', { ...FILLED, kinds: ['rsvp_status'], eventId: '' }),
    ).toMatchObject({ ok: false, fieldErrors: [{ path: 'rule.rsvp_status' }] });
    expect(form.rulesOfDraft('group', { ...FILLED, kinds: [] })).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'rules' }],
    });
  });

  it('draws a saved segment as the boxes that build it again', () => {
    const rules: SegmentRule[] = [
      { kind: 'group', groupIds: [OTHER_GROUP] },
      { kind: 'joined_within', days: 7 },
      { kind: 'attended', withinDays: 60 },
      { kind: 'rsvp_status', eventId: EVENT, statuses: ['maybe'] },
      { kind: 'topics', interests: ['chess', 'hiking'] },
    ];
    expect(form.rulesOfDraft('network', form.draftOfRules(rules))).toEqual({ ok: true, rules });
  });

  it('reads the boxes a form posted, dropping a kind or an answer it does not know', () => {
    const draft = form.draftOfForm(
      formOf({
        ruleKinds: ['joined_within', 'everyone', 'rsvp_status'],
        joinedDays: '14',
        eventId: EVENT,
        statuses: ['going', 'removed'],
      }),
    );
    expect(draft.kinds).toEqual(['joined_within', 'rsvp_status']);
    expect(draft.statuses).toEqual(['going']);
  });

  it('moves a refusal at a wire position to the fieldset of the rule sent there', () => {
    const rules: SegmentRule[] = [
      { kind: 'group', groupIds: [OTHER_GROUP] },
      { kind: 'rsvp_status', eventId: EVENT, statuses: ['going'] },
    ];
    expect(
      form
        .fieldErrorsByKind(rules, [
          { path: 'rules.0.groupIds', code: 'not_network_group', message: 'a' },
          { path: 'rules.1', code: 'unavailable', message: 'b' },
          { path: 'rules.4.days', code: 'x', message: 'c' },
          { path: 'name', code: 'taken', message: 'd' },
        ])
        .map((error) => error.path),
    ).toEqual(['rule.group', 'rule.rsvp_status', 'rules.4.days', 'name']);
  });

  it('names a subject by exactly one id field', () => {
    expect(form.segmentSubjectOf(formOf({ groupId: GROUP }))).toEqual({ type: 'group', id: GROUP });
    expect(form.segmentSubjectOf(formOf({ networkId: NETWORK }))).toEqual({
      type: 'network',
      id: NETWORK,
    });
    expect(form.segmentSubjectOf(formOf({ groupId: GROUP, networkId: NETWORK }))).toBeUndefined();
    expect(form.segmentSubjectOf(formOf({}))).toBeUndefined();
  });

  it('builds each owner’s section paths', () => {
    expect(form.segmentsPath({ type: 'group', id: GROUP })).toBe(`/g/${GROUP}/segments`);
    expect(form.segmentsPath({ type: 'network', id: NETWORK }, SEGMENT)).toBe(
      `/n/${NETWORK}/segments/${SEGMENT}`,
    );
  });
});

/* ----------------------------------------------------------- the actions */

describe('saving a segment', () => {
  const saved = (fields: Record<string, string | readonly string[]>) =>
    actions.saveSegmentAction(undefined, formOf(fields));

  it('saves a network’s segment after asking the network’s broadcast key, then goes back to the list', async () => {
    apiFetch.mockResolvedValueOnce(segmentView('network', NETWORK));
    await expect(
      saved({
        networkId: NETWORK,
        name: ' Hikers ',
        ruleKinds: ['topics', 'group'],
        groupIds: [OTHER_GROUP],
        interests: ['hiking'],
      }),
    ).rejects.toThrow(`NEXT_REDIRECT /n/${NETWORK}/segments?done=saved`);
    expect(requireNetworkPermission).toHaveBeenCalledWith(NETWORK, 'permission.group.broadcast');
    expect(requireGroupPermission).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/broadcast-segments',
        body: {
          subjectType: 'network',
          subjectId: NETWORK,
          name: 'Hikers',
          rules: [
            { kind: 'group', groupIds: [OTHER_GROUP] },
            { kind: 'topics', interests: ['hiking'] },
          ],
        },
      }),
    );
  });

  it('refuses before any call without the key, with both subjects, or with neither', async () => {
    requireGroupPermission.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    const fields = { name: 'x', ruleKinds: 'joined_within', joinedDays: '5' };
    expect(await saved({ ...fields, groupId: GROUP })).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(await saved({ ...fields, groupId: GROUP, networkId: NETWORK })).toMatchObject({
      ok: false,
    });
    expect(await saved(fields)).toMatchObject({ ok: false });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps an unfinished rule and a missing name on the page, beside them', async () => {
    const result = await saved({
      groupId: GROUP,
      name: ' ',
      ruleKinds: 'attended',
      attendedDays: '',
    });
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? [] : result.fieldErrors.map((error) => error.path)).toEqual([
      'name',
      'rule.attended',
    ]);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('puts the API’s refusal of one rule beside that rule, and words the flag and the cap by code', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(422, {
        code: 'unprocessable_entity',
        message: 'The segment could not be saved as written.',
        fieldErrors: [],
        details: {
          reason: 'invalid',
          fieldErrors: [{ field: 'rules.1.eventId', code: 'not_subjects_event', message: 'no' }],
        },
      } as never),
    );
    const refused = await saved({
      groupId: GROUP,
      name: 'Going to the gala',
      ruleKinds: ['joined_within', 'rsvp_status'],
      joinedDays: '30',
      eventId: EVENT,
      statuses: 'going',
    });
    expect(refused).toMatchObject({
      ok: false,
      code: 'invalid',
      fieldErrors: [{ path: 'rule.rsvp_status', code: 'not_subjects_event' }],
    });

    apiFetch.mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'Saved segments are not available here.',
        fieldErrors: [],
        details: { reason: 'flag' },
      } as never),
    );
    expect(
      await saved({ groupId: GROUP, name: 'x', ruleKinds: 'joined_within', joinedDays: '5' }),
    ).toMatchObject({ ok: false, code: 'flag' });
  });

  it('changes a segment only after reading that it is this subject’s', async () => {
    apiFetch.mockResolvedValueOnce(segmentView('group', OTHER_GROUP));
    expect(
      await saved({
        groupId: GROUP,
        segmentId: SEGMENT,
        name: 'x',
        ruleKinds: 'joined_within',
        joinedDays: '5',
      }),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(apiFetch).toHaveBeenCalledTimes(1);

    apiFetch.mockResolvedValueOnce(segmentView('group', GROUP));
    apiFetch.mockResolvedValueOnce(segmentView('group', GROUP));
    await expect(
      saved({
        groupId: GROUP,
        segmentId: SEGMENT,
        name: 'Renamed',
        ruleKinds: 'joined_within',
        joinedDays: '5',
      }),
    ).rejects.toThrow(`NEXT_REDIRECT /g/${GROUP}/segments?done=saved`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'PATCH',
        path: `/broadcast-segments/${SEGMENT}`,
        body: { name: 'Renamed', rules: [{ kind: 'joined_within', days: 5 }] },
      }),
    );
  });
});

describe('deleting and counting', () => {
  it('deletes only with the confirmation ticked and only this subject’s segment', async () => {
    expect(
      await actions.deleteSegmentAction(undefined, formOf({ groupId: GROUP, segmentId: SEGMENT })),
    ).toMatchObject({ ok: false, fieldErrors: [{ path: 'confirm' }] });
    expect(apiFetch).not.toHaveBeenCalled();

    apiFetch.mockResolvedValueOnce(segmentView('network', NETWORK));
    expect(
      await actions.deleteSegmentAction(
        undefined,
        formOf({ groupId: GROUP, segmentId: SEGMENT, confirm: 'on' }),
      ),
    ).toMatchObject({ ok: false, code: 'not_found' });

    apiFetch.mockResolvedValueOnce(segmentView('group', GROUP));
    apiFetch.mockResolvedValueOnce(undefined);
    await expect(
      actions.deleteSegmentAction(
        undefined,
        formOf({ groupId: GROUP, segmentId: SEGMENT, confirm: 'on' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /g/${GROUP}/segments?done=deleted`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'DELETE', path: `/broadcast-segments/${SEGMENT}` }),
    );
  });

  it('counts an unsaved definition only once it parses, through the API', async () => {
    expect(
      await actions.countSegmentDraftAction(formOf({ groupId: GROUP, ruleKinds: 'joined_within' })),
    ).toMatchObject({ ok: false });
    expect(apiFetch).not.toHaveBeenCalled();

    apiFetch.mockResolvedValueOnce({ count: 3, population: 10 });
    expect(
      await actions.countSegmentDraftAction(
        formOf({ groupId: GROUP, ruleKinds: 'joined_within', joinedDays: '30' }),
      ),
    ).toEqual({ ok: true, data: { count: 3, population: 10 } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/broadcast-segments/count',
        body: {
          subjectType: 'group',
          subjectId: GROUP,
          rules: [{ kind: 'joined_within', days: 30 }],
        },
      }),
    );
  });

  it('counts a picked segment for the composer only when it is the subject’s', async () => {
    apiFetch.mockResolvedValueOnce(segmentView('group', GROUP));
    apiFetch.mockResolvedValueOnce({ count: 2, population: 9 });
    expect(
      await actions.countSavedSegmentAction(formOf({ groupId: GROUP, segmentId: SEGMENT })),
    ).toEqual({ ok: true, data: { count: 2, population: 9 } });

    apiFetch.mockResolvedValueOnce(segmentView('group', OTHER_GROUP));
    expect(
      await actions.countSavedSegmentAction(formOf({ groupId: GROUP, segmentId: SEGMENT })),
    ).toMatchObject({ ok: false, code: 'not_found' });
  });
});

describe('a campaign to a segment', () => {
  const sentView = (subjectType: 'group' | 'network', subjectId: string) => ({
    id: SENT,
    subjectType,
    subjectId,
    senderUserId: SEGMENT,
    audience: 'segment',
    title: 'Hello',
    body: 'Hi there',
    status: 'queued',
    createdAt: NOW,
    completedAt: null,
    tracking: { targeted: 2, notified: 0, inboxDelivered: 0, inboxRead: 0, opened: 0 },
  });
  const message = { title: 'Hello', body: 'Hi there', idempotencyKey: KEY };

  it('is a broadcast whose audience names the segment, from a group and from a network', async () => {
    apiFetch.mockResolvedValueOnce(sentView('group', GROUP));
    await expect(
      sendGroupBroadcastAction(
        undefined,
        formOf({ ...message, groupId: GROUP, audience: 'segment', segmentId: SEGMENT }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: '/broadcasts',
        body: expect.objectContaining({
          subjectType: 'group',
          audience: { kind: 'segment', segmentId: SEGMENT },
        }),
      }),
    );

    apiFetch.mockResolvedValueOnce(sentView('network', NETWORK));
    await expect(
      sendNetworkBroadcastAction(
        undefined,
        formOf({ ...message, networkId: NETWORK, audience: 'segment', segmentId: SEGMENT }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          subjectType: 'network',
          audience: { kind: 'segment', segmentId: SEGMENT },
        }),
      }),
    );
  });

  it('refuses a segment audience naming no segment, before any call', async () => {
    const result = await sendGroupBroadcastAction(
      undefined,
      formOf({ ...message, groupId: GROUP, audience: 'segment' }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(result?.ok === false ? result.fieldErrors.map((error) => error.path) : []).toContain(
      'audience.segmentId',
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
