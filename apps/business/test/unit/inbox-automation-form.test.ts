/**
 * Reading the inbox automation form (TASK-332 · `INB-2`).
 */

import { describe, expect, it } from 'vitest';

import { localInputValue, readAutomationForm } from '@/lib/inbox-automation-form';

const RULES = {
  savedRepliesMax: 20,
  followUpsMax: 3,
  followUpMinHours: 4,
  followUpMaxHours: 168,
  bodyMax: 300,
};

function form(fields: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const entry of typeof value === 'string' ? [value] : value) data.append(name, entry);
  }
  return data;
}

describe('the automation form', () => {
  it('reads the three messages into one document, skipping rows nobody filled in', () => {
    const read = readAutomationForm(
      form({
        instantEnabled: 'on',
        instantBody: '  Thanks, we will reply shortly.  ',
        awayBody: '',
        awayUntil: '',
        followUpHours: ['24', '', '72'],
        followUpBody: ['Still interested?', '', 'Last check.'],
      }),
      RULES,
    );
    expect(read).toEqual({
      ok: true,
      settings: {
        instantReply: { enabled: true, body: 'Thanks, we will reply shortly.' },
        away: { enabled: false, body: '', until: null },
        followUps: [
          { afterHours: 24, body: 'Still interested?' },
          { afterHours: 72, body: 'Last check.' },
        ],
      },
    });
  });

  it('keeps the instant the browser worked out for "back at"', () => {
    const read = readAutomationForm(
      form({ awayEnabled: 'on', awayBody: 'Back Monday.', awayUntil: '2026-12-14T09:00:00.000Z' }),
      RULES,
    );
    expect(read.ok && read.settings.away).toEqual({
      enabled: true,
      body: 'Back Monday.',
      until: '2026-12-14T09:00:00.000Z',
    });
  });

  it('names the box when a message is on with no words, or a step is half filled in', () => {
    const on = readAutomationForm(form({ instantEnabled: 'on', instantBody: ' ' }), RULES);
    expect(on.ok ? [] : on.fieldErrors.map((error) => error.path)).toEqual(['instantReply.body']);

    const half = readAutomationForm(
      form({
        followUpHours: ['', 'soon'],
        followUpBody: ['Words but no hours.', 'Hours not a number.'],
      }),
      RULES,
    );
    expect(half.ok).toBe(false);
    expect(half.ok ? [] : half.fieldErrors.map((error) => error.path)).toContain(
      'followUps.0.afterHours',
    );
  });

  it('shows an instant in the zone the browser is in', () => {
    expect(localInputValue('2026-12-14T09:00:00.000Z', 300)).toBe('2026-12-14T04:00');
    expect(localInputValue('2026-12-14T09:00:00.000Z', -480)).toBe('2026-12-14T17:00');
    expect(localInputValue(null, 0)).toBe('');
    expect(localInputValue('not a date', 0)).toBe('');
  });
});
