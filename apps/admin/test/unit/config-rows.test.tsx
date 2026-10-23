/**
 * A Global Settings row shows its own saves without a page refresh (TASK-161; `CFG-1`).
 *
 * Neither config action revalidates the page any more — one save re-rendered
 * all ~600 rows — so the row's list is the page's read plus each answer. The
 * failure worth guarding is a stale list: a second save still showing the
 * first value, or a removed scope still listed beside "Removed". The editor
 * is a disclosure (~1,170 forms were the page's weight), so it is also held to
 * mounting nothing until opened and keeping nothing stale once closed.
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
    fireEvent.click(screen.getByRole('button', { name: 'Edit rps.best_of' }));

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

  it('draws no form until opened, and a reopened editor starts from the stored rows', async () => {
    setConfigAction.mockResolvedValueOnce({
      ok: true,
      data: {
        kind: 'set',
        key: 'rps.best_of',
        scope: 'global',
        rows: [row('global', 5, OPERATOR)],
      },
    });

    const { container } = render(<ConfigSettingRow setting={SETTING} canEdit csrfField={null} />);
    expect(container.querySelector('form')).toBeNull();

    const toggle = screen.getByRole('button', { name: 'Edit rps.best_of' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleName('Close rps.best_of');
    // The disclosure names what it opened.
    expect(document.getElementById(toggle.getAttribute('aria-controls') ?? '')).toContainElement(
      screen.getByRole('button', { name: 'Save' }),
    );

    fireEvent.change(screen.getByLabelText('Value', { exact: true }), { target: { value: '5' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    expect(screen.getByText(/Saved, and recorded/u)).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(container.querySelector('form')).toBeNull();
    expect(toggle).not.toHaveAttribute('aria-controls');
    // Closing keeps the stored row, and nothing of the editor's last answer.
    expect(within(screen.getByRole('list')).getByText('5')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.queryByText(/Saved, and recorded/u)).toBeNull();
    expect(screen.getByLabelText('Value', { exact: true })).toHaveValue('5');
  });

  it('asks for a page refresh only on a screen that shows a slice', () => {
    const { container, rerender } = render(
      <ConfigSettingRow setting={SETTING} canEdit csrfField={null} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit rps.best_of' }));
    expect(container.querySelector('input[name="refresh"]')).toBeNull();

    rerender(<ConfigSettingRow setting={SETTING} canEdit csrfField={null} refreshesPage />);
    expect(container.querySelectorAll('input[name="refresh"]')).toHaveLength(2);
  });

  it('offers no editor to an operator who may only read', () => {
    render(<ConfigSettingRow setting={SETTING} canEdit={false} csrfField={null} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
