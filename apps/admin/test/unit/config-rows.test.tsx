/**
 * A Global Settings row shows its own saves without a page refresh (TASK-161; `CFG-1`).
 *
 * Neither config action revalidates the page any more — one save re-rendered
 * all ~600 rows — so the row's list is the page's read plus each answer. The
 * failure worth guarding is a stale list: a second save still showing the
 * first value, or a removed scope still listed beside "Removed".
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ConfigSettingRow } from '../../src/components/config/config-setting';
import { rowsAfter, type ConfigWriteResult } from '../../src/lib/config-rows';
import type { ConfigRow, ConfigSetting } from '../../src/lib/server/config';

const { setConfigAction, clearConfigAction } = vi.hoisted(() => ({
  setConfigAction: vi.fn(),
  clearConfigAction: vi.fn(),
}));
vi.mock('../../src/actions/config.actions', () => ({ setConfigAction, clearConfigAction }));

const AT = '2026-10-23T08:00:00.000Z';
const OPERATOR = '170fb708-5b58-4a22-95b6-003d69520791';

function row(
  scope: ConfigRow['scope'],
  value: unknown,
  updatedBy: string | null = null,
): ConfigRow {
  return { key: 'rps.best_of', scope, value, updatedBy, updatedAt: AT };
}

const SETTING: ConfigSetting = {
  key: 'rps.best_of',
  description: 'Games per match.',
  source: 'PDD §21',
  scope: 'global',
  default: 3,
  requiresAdministratorValue: false,
  rows: [row('global', 3)],
};

describe('rowsAfter', () => {
  it('takes the API’s list on a save, other scopes included', () => {
    const saved: ConfigWriteResult = {
      kind: 'set',
      key: 'rps.best_of',
      scope: 'global',
      rows: [row('region:GB', 5), row('global', 7, OPERATOR)],
    };
    expect(rowsAfter([row('global', 3)], saved)).toEqual(saved.rows);
  });

  it('drops only the removed scope', () => {
    const cleared: ConfigWriteResult = { kind: 'cleared', key: 'rps.best_of', scope: 'region:GB' };
    expect(rowsAfter([row('region:GB', 5), row('global', 3)], cleared)).toEqual([row('global', 3)]);
  });
});

describe('ConfigSettingRow', () => {
  it('lists each save’s value and a removal, with no refresh', async () => {
    setConfigAction
      .mockResolvedValueOnce({
        ok: true,
        data: {
          kind: 'set',
          key: 'rps.best_of',
          scope: 'global',
          rows: [row('global', 5, OPERATOR)],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          kind: 'set',
          key: 'rps.best_of',
          scope: 'global',
          rows: [row('global', 7, OPERATOR)],
        },
      });
    clearConfigAction.mockResolvedValueOnce({
      ok: true,
      data: { kind: 'cleared', key: 'rps.best_of', scope: 'global' },
    });

    render(<ConfigSettingRow setting={SETTING} canEdit csrfField={null} />);
    const list = (): HTMLElement => screen.getByRole('list');
    expect(within(list()).getByText('3')).toBeInTheDocument();

    for (const value of ['5', '7']) {
      fireEvent.change(screen.getByLabelText('Value', { exact: true }), {
        target: { value },
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      });
      // The stored value, from the save's own answer, and nothing older.
      expect(within(list()).getByText(value)).toBeInTheDocument();
      expect(within(list()).getAllByRole('listitem')).toHaveLength(1);
      // The editor re-seeds from it too, so the next save starts from it.
      expect(screen.getByLabelText('Value', { exact: true })).toHaveValue(value);
    }
    expect(setConfigAction).toHaveBeenCalledTimes(2);
    expect(within(list()).getByText(/by 170fb708/u)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    });
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.getByText(/resolves from its catalogued default/u)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });
});
