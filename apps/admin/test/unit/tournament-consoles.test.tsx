/**
 * Events ▸ Tournaments and ▸ Tournament Rulesets (TASK-244f · `TRN-1`,
 * `TRN-2`): the schema-driven ruleset form — that it draws one control per
 * property of the sport's contracts schema and reads them back into exactly
 * what the schema parses (the preset round-trips through the rendered form),
 * that a refusal lands on its box worded as a sentence, from the schema here
 * or from the API's `details.path` — and the actions: what each sends, where
 * it lands, and that nothing is sent for a box the schema refuses.
 */

import { render, screen } from '@testing-library/react';
import {
  PICKLEBALL_USAP_2026_PRESET,
  PickleballRulesetSchema,
  TOURNAMENT_STATUSES,
  TOURNAMENT_TRANSITIONS,
  canTransition,
  RULESET_STATUSES,
  type TournamentRulesetView,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => refresh(),
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise: (...args: unknown[]) => authorise(...args) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/tournaments.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { EditRulesetForm, NewRulesetForm } = await import('@/components/tournaments/ruleset-forms');
const lib = await import('@/lib/tournament-consoles');

const RULESET_ID = '44444444-4444-4444-8444-444444444444';
const NEXT_ID = '55555555-5555-4555-8555-555555555555';
const TOURNAMENT_ID = '66666666-6666-4666-8666-666666666666';
const RULESETS = '/events/tournament-rulesets';

const DRAFT: TournamentRulesetView = {
  id: RULESET_ID,
  sport: 'pickleball',
  key: 'pickleball_local',
  version: 2,
  name: 'Local rally',
  settings: { ...PICKLEBALL_USAP_2026_PRESET, scoring: 'rally', pointCap: 15 },
  status: 'draft',
  createdBy: null,
  publishedAt: null,
  createdAt: '2026-11-26T00:00:00.000Z',
};

/** The preset's boxes, as the rendered form posts them. */
function presetBoxes(overrides: Record<string, string> = {}): FormData {
  const data = new FormData();
  const boxes: Record<string, string> = {
    sport: 'pickleball',
    key: 'pickleball_local',
    name: 'Local rally',
    'settings.sport': 'pickleball',
    'settings.scoring': 'side_out',
    'settings.gamesPerMatch': '3',
    'settings.finalGamesPerMatch': '',
    'settings.pointsToWin': '11',
    'settings.winBy': '2',
    'settings.pointCap': '',
    'settings.formats.0': 'round_robin',
    'settings.formats.1': 'single_elimination',
    'settings.formats.2': 'pools_knockout',
    'settings.entryKinds.0': 'singles',
    'settings.entryKinds.1': 'doubles',
    'settings.tiebreakOrder.0': 'matches_won',
    'settings.tiebreakOrder.1': 'head_to_head',
    'settings.tiebreakOrder.2': 'game_ratio',
    'settings.tiebreakOrder.3': 'point_ratio',
    'settings.tiebreakOrder.4': 'lot',
    'settings.matchMinutes': '25',
    ...overrides,
  };
  for (const [name, value] of Object.entries(boxes)) data.set(name, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token', actorId: 'actor' } });
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
});

describe('the fields a sport’s schema draws', () => {
  it('is one control per property of the pickleball schema, of the property’s kind', () => {
    const fields = lib.settingsFieldsFor('pickleball');
    expect(fields.map((field) => [field.name, field.kind])).toEqual([
      ['sport', 'fixed'],
      ['scoring', 'choice'],
      ['gamesPerMatch', 'choice'],
      ['finalGamesPerMatch', 'choice'],
      ['pointsToWin', 'number'],
      ['winBy', 'choice'],
      ['pointCap', 'number'],
      ['formats', 'ordered'],
      ['entryKinds', 'ordered'],
      ['tiebreakOrder', 'ordered'],
      ['matchMinutes', 'number'],
    ]);
    // Every property the schema has, and nothing else.
    expect(fields.map((field) => field.name).toSorted()).toEqual(
      Object.keys(PICKLEBALL_USAP_2026_PRESET).toSorted(),
    );
    expect(fields.find((field) => field.name === 'pointsToWin')).toMatchObject({
      integer: true,
      min: 5,
      max: 25,
      nullable: false,
    });
    expect(fields.find((field) => field.name === 'pointCap')).toMatchObject({ nullable: true });
    // TASK-245a (q1375): a ruleset may offer double elimination, drawn from the catalogue.
    expect(fields.find((field) => field.name === 'formats')).toMatchObject({
      // TASK-248 (q1396): and Swiss, the same way.
      options: [
        'round_robin',
        'single_elimination',
        'pools_knockout',
        'double_elimination',
        'swiss',
        // TASK-248a (q1420): and rotating partners.
        'rotating_partners',
      ],
    });
    expect(lib.choiceLabel('double_elimination')).toBe('double elimination');
    expect(lib.choiceLabel('swiss')).toBe('swiss');
    expect(lib.choiceLabel('rotating_partners')).toBe('rotating partners');
    expect(fields.find((field) => field.name === 'finalGamesPerMatch')).toMatchObject({
      options: [1, 3, 5],
      nullable: true,
    });
  });

  it('words every field of golf and bowling (TASK-247)', () => {
    for (const sport of ['golf', 'bowling'] as const) {
      const fields = lib.settingsFieldsFor(sport);
      expect(fields.length, sport).toBeGreaterThan(0);
      for (const field of fields) expect(lib.SETTINGS_LABELS[field.name], field.name).toBeDefined();
    }
    expect(lib.RULESET_PRESETS.golf?.sport).toBe('golf');
    expect(lib.RULESET_PRESETS.bowling?.sport).toBe('bowling');
    // Every sport has a schema since TASK-247: none draws an empty form.
    expect(lib.settingsFieldsFor('golf').map((field) => field.name)).toContain(
      'strokeNetAllowancePercent',
    );
  });

  it('leaves an optional field out when empty, and keeps it when chosen (TASK-247b, q1378)', () => {
    const golf = lib.settingsFieldsFor('golf');
    expect(golf.find((field) => field.name === 'matchPlay')).toEqual({
      kind: 'json',
      name: 'matchPlay',
      optional: true,
    });
    const bowling = lib.settingsFieldsFor('bowling');
    expect(bowling.find((field) => field.name === 'teamFormat')).toEqual({
      kind: 'choice',
      name: 'teamFormat',
      options: ['summed'],
      nullable: true,
      optional: true,
    });
    const boxes = new Map<string, string>([
      ['settings.matchPlay', ''],
      ['settings.teamFormat', ''],
    ]);
    const reader = { get: (name: string) => boxes.get(name) ?? null };
    expect('matchPlay' in lib.settingsFromForm(golf, reader)).toBe(false);
    expect('teamFormat' in lib.settingsFromForm(bowling, reader)).toBe(false);
    boxes.set('settings.teamFormat', 'summed');
    boxes.set(
      'settings.matchPlay',
      '{"competitions":["singles"],"singlesAllowancePercent":100,"fourBallAllowancePercent":90,"halvedMatch":"extra_holes"}',
    );
    expect(lib.settingsFromForm(bowling, reader)['teamFormat']).toBe('summed');
    expect(lib.settingsFromForm(golf, reader)['matchPlay']).toMatchObject({
      competitions: ['singles'],
    });
  });

  it('reads four-ball stroke play’s optional allowance as a number, or leaves it out (TASK-247c, q1415)', () => {
    const golf = lib.settingsFieldsFor('golf');
    expect(golf.find((field) => field.name === 'fourBallStrokeAllowancePercent')).toEqual({
      kind: 'json',
      name: 'fourBallStrokeAllowancePercent',
      optional: true,
    });
    expect(lib.SETTINGS_LABELS['fourBallStrokeAllowancePercent']).toBeDefined();
    const boxes = new Map<string, string>([['settings.fourBallStrokeAllowancePercent', '']]);
    const reader = { get: (name: string) => boxes.get(name) ?? null };
    expect('fourBallStrokeAllowancePercent' in lib.settingsFromForm(golf, reader)).toBe(false);
    boxes.set('settings.fourBallStrokeAllowancePercent', '85');
    expect(lib.settingsFromForm(golf, reader)['fourBallStrokeAllowancePercent']).toBe(85);
  });

  it('words every field of the team sports (TASK-246)', () => {
    for (const sport of ['volleyball', 'basketball'] as const) {
      const fields = lib.settingsFieldsFor(sport);
      expect(fields.length, sport).toBeGreaterThan(0);
      for (const field of fields) expect(lib.SETTINGS_LABELS[field.name], field.name).toBeDefined();
    }
    expect(lib.RULESET_PRESETS.volleyball?.sport).toBe('volleyball');
    expect(lib.RULESET_PRESETS.basketball?.sport).toBe('basketball');
  });

  it('has a preset that parses with its own sport’s schema, for every preset', () => {
    for (const [sport, preset] of Object.entries(lib.RULESET_PRESETS)) {
      const schema = lib.settingsSchemaFor(sport as 'pickleball');
      expect(schema?.safeParse(preset).success, sport).toBe(true);
    }
  });

  it('round-trips the preset through the rendered new-draft form', () => {
    render(<NewRulesetForm csrfField={null} />);
    const formElement = screen.getByRole('form', { name: 'New ruleset' }) as HTMLFormElement;
    const read = lib.settingsFromForm(
      lib.settingsFieldsFor('pickleball'),
      new FormData(formElement),
    );
    expect(PickleballRulesetSchema.parse(read)).toEqual(PICKLEBALL_USAP_2026_PRESET);
    expect(screen.getByLabelText('Points to win')).toHaveValue('11');
    expect(screen.getByLabelText('Tiebreak order, position 5')).toHaveValue('lot');
    expect(screen.getByLabelText('Tiebreak order, position 6')).toHaveValue('');
  });

  it('round-trips a draft’s own settings through its edit form', () => {
    render(<EditRulesetForm ruleset={DRAFT} csrfField={null} />);
    const formElement = screen.getByRole('form', {
      name: 'Edit pickleball_local v2',
    }) as HTMLFormElement;
    const read = lib.settingsFromForm(
      lib.settingsFieldsFor('pickleball'),
      new FormData(formElement),
    );
    expect(PickleballRulesetSchema.parse(read)).toEqual(DRAFT.settings);
  });

  it('reads an empty nullable box as null and an unreadable number as NaN', () => {
    const read = lib.settingsFromForm(
      lib.settingsFieldsFor('pickleball'),
      presetBoxes({ 'settings.pointsToWin': 'eleven', 'settings.pointCap': '' }),
    );
    expect(read['pointCap']).toBeNull();
    expect(read['pointsToWin']).toBeNaN();
  });

  it('keeps an ordered list’s order and drops its empty positions', () => {
    const read = lib.settingsFromForm(
      lib.settingsFieldsFor('pickleball'),
      presetBoxes({
        'settings.tiebreakOrder.0': 'point_ratio',
        'settings.tiebreakOrder.1': '',
        'settings.tiebreakOrder.2': 'matches_won',
        'settings.tiebreakOrder.3': '',
        'settings.tiebreakOrder.4': 'lot',
      }),
    );
    expect(read['tiebreakOrder']).toEqual(['point_ratio', 'matches_won', 'lot']);
  });

  it('lands a refusal on its field: a schema path, a settings-relative API path, or its own box', () => {
    const fields = lib.settingsFieldsFor('pickleball');
    expect(lib.settingsErrorPath(fields, ['pointCap'])).toBe('settings.pointCap');
    expect(lib.settingsErrorPath(fields, ['tiebreakOrder', 3])).toBe('settings.tiebreakOrder');
    expect(lib.settingsErrorPath(fields, 'pointsToWin')).toBe('settings.pointsToWin');
    expect(lib.settingsErrorPath(fields, 'settings.winBy')).toBe('settings.winBy');
    expect(lib.settingsErrorPath(fields, 'key')).toBe('key');
  });

  it('words a refusal by its field, and keeps a refinement’s own sentence', () => {
    const fields = lib.settingsFieldsFor('pickleball');
    const parsed = PickleballRulesetSchema.safeParse(
      lib.settingsFromForm(
        fields,
        presetBoxes({ 'settings.pointsToWin': '40', 'settings.pointCap': '6' }),
      ),
    );
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const byPath = Object.fromEntries(
      lib.settingsFieldErrors(fields, parsed.error).map((error) => [error.path, error.message]),
    );
    expect(byPath['settings.pointsToWin']).toBe('Points to win: 5 to 25, whole.');
    const capped = PickleballRulesetSchema.safeParse(
      lib.settingsFromForm(fields, presetBoxes({ 'settings.pointCap': '15' })),
    );
    expect(capped.success).toBe(true);
    const below = PickleballRulesetSchema.safeParse(
      lib.settingsFromForm(fields, presetBoxes({ 'settings.pointCap': '10' })),
    );
    if (below.success) throw new Error('a cap below the target must be refused');
    expect(lib.settingsFieldErrors(fields, below.error)).toEqual([
      { path: 'settings.pointCap', code: 'custom', message: 'a point cap is above the target' },
    ]);
  });
});

describe('the lifecycle', () => {
  it('offers Cancel exactly where the tournament machine allows cancelled (q1371)', () => {
    for (const status of TOURNAMENT_STATUSES) {
      expect(lib.tournamentCancellable(status), status).toBe(
        canTransition(TOURNAMENT_TRANSITIONS, status, 'cancelled'),
      );
    }
  });

  it('offers exactly the moves the service accepts from each status', () => {
    expect(Object.fromEntries(RULESET_STATUSES.map((s) => [s, lib.rulesetMovesFor(s)]))).toEqual({
      draft: ['publish'],
      published: ['retire', 'version'],
      retired: ['version'],
    });
  });

  it('reads an outcome only from its closed list', () => {
    expect(lib.tournamentOutcomeOf('published')).toBe('published');
    expect(lib.tournamentOutcomeOf('<script>')).toBeUndefined();
    expect(lib.tournamentOutcomeOf(['published'])).toBeUndefined();
  });

  it('waives only a pending or failed bill', () => {
    expect(
      (['pending', 'paid', 'failed', 'waived', 'none'] as const).filter(lib.feeBillWaivable),
    ).toEqual(['pending', 'failed']);
  });

  it('lists a key’s versions together, newest first', () => {
    const rows = [
      { key: 'b', version: 1 },
      { key: 'a', version: 1 },
      { key: 'a', version: 3 },
      { key: 'a', version: 2 },
    ];
    expect(lib.rulesetsByKey(rows)).toEqual([
      { key: 'a', version: 3 },
      { key: 'a', version: 2 },
      { key: 'a', version: 1 },
      { key: 'b', version: 1 },
    ]);
  });
});

describe('the actions', () => {
  it('creates a draft from the boxes, parsed by the schema, then opens it', async () => {
    apiFetch.mockResolvedValue({ ...DRAFT, settings: PICKLEBALL_USAP_2026_PRESET });
    await expect(actions.createRulesetAction(undefined, presetBoxes())).rejects.toThrow(
      `NEXT_REDIRECT ${RULESETS}/${RULESET_ID}?done=created`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.tournament.rulesets');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/tournament-rulesets',
        body: {
          sport: 'pickleball',
          key: 'pickleball_local',
          name: 'Local rally',
          settings: PICKLEBALL_USAP_2026_PRESET,
        },
      }),
    );
  });

  it('names a bad key and a number out of range, and sends nothing', async () => {
    const result = await actions.createRulesetAction(
      undefined,
      presetBoxes({ key: 'Not A Key', 'settings.matchMinutes': '2' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const byPath = Object.fromEntries(
      result.fieldErrors.map((error) => [error.path, error.message]),
    );
    expect(byPath).toEqual({
      key: 'Lower-case letters, digits and underscores, 2 to 64 — e.g. pickleball_local_rally.',
      'settings.matchMinutes': 'Minutes per match (estimate): 5 to 240, whole.',
    });
  });

  it('lands the API’s settings refusal on the field its details.path names', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(422, {
        code: 'validation_failed',
        message: 'This key belongs to another sport.',
        fieldErrors: [],
        details: { reason: 'invalid_settings', path: 'key' },
      }),
    );
    const result = await actions.createRulesetAction(undefined, presetBoxes());
    expect(result).toMatchObject({
      ok: false,
      message: 'This key belongs to another sport.',
      fieldErrors: [{ path: 'key', message: 'This key belongs to another sport.' }],
    });

    apiFetch.mockRejectedValue(
      new ApiError(422, {
        code: 'validation_failed',
        message: 'These rules are not valid.',
        fieldErrors: [],
        details: { reason: 'invalid_settings', path: 'winBy', issue: 'Invalid input' },
      }),
    );
    const settings = await actions.createRulesetAction(undefined, presetBoxes());
    expect(settings).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'settings.winBy', message: 'Invalid input' }],
    });
  });

  it('edits a draft in place, reading the boxes with the sport the API holds', async () => {
    apiFetch.mockResolvedValueOnce(DRAFT).mockResolvedValueOnce(DRAFT);
    const result = await actions.updateRulesetAction(
      undefined,
      presetBoxes({ rulesetId: RULESET_ID, sport: 'tennis', 'settings.pointsToWin': '15' }),
    );
    expect(result).toEqual({ ok: true, data: { id: RULESET_ID } });
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'PATCH',
        path: `/admin/tournament-rulesets/${RULESET_ID}`,
        body: {
          name: 'Local rally',
          settings: { ...PICKLEBALL_USAP_2026_PRESET, pointsToWin: 15 },
        },
      }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('publishes and retires in place, and lands a new version on the new row', async () => {
    apiFetch.mockResolvedValue(DRAFT);
    const move = (name: string): FormData => {
      const data = new FormData();
      data.set('rulesetId', RULESET_ID);
      data.set('move', name);
      return data;
    };
    await expect(actions.moveRulesetAction(undefined, move('publish'))).rejects.toThrow(
      `NEXT_REDIRECT ${RULESETS}/${RULESET_ID}?done=published`,
    );
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `/admin/tournament-rulesets/${RULESET_ID}/publish` }),
    );
    await expect(actions.moveRulesetAction(undefined, move('retire'))).rejects.toThrow(
      `NEXT_REDIRECT ${RULESETS}/${RULESET_ID}?done=retired`,
    );
    apiFetch.mockResolvedValue({ ...DRAFT, id: NEXT_ID, version: 3 });
    await expect(actions.moveRulesetAction(undefined, move('version'))).rejects.toThrow(
      `NEXT_REDIRECT ${RULESETS}/${NEXT_ID}?done=versioned`,
    );
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `/admin/tournament-rulesets/${RULESET_ID}/versions` }),
    );
    const refused = await actions.moveRulesetAction(undefined, move('delete'));
    expect(refused.ok).toBe(false);
  });

  it('waives a bill only with a reason, under the finance key', async () => {
    const data = new FormData();
    data.set('tournamentId', TOURNAMENT_ID);
    data.set('reason', '   ');
    const refused = await actions.waiveFeeBillAction(undefined, data);
    expect(refused.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();

    data.set('reason', 'Charity event, agreed by finance.');
    await expect(actions.waiveFeeBillAction(undefined, data)).rejects.toThrow(
      `NEXT_REDIRECT /events/tournaments/${TOURNAMENT_ID}?done=waived`,
    );
    expect(authorise).toHaveBeenLastCalledWith(expect.any(FormData), 'permission.finance.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/tournaments/${TOURNAMENT_ID}/fee-bill/waive`,
        body: { reason: 'Charity event, agreed by finance.' },
      }),
    );
  });
});
