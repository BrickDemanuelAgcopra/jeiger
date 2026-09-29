/**
 * The Guest Manager's back office, pure parts (P97d · `RST-2`).
 *
 * 1. **A to-go order offers exactly what the owner's transition table allows**,
 *    swept for every status and every act (the P81b rule).
 * 2. **Every form reader produces what the contracts write schema accepts**, and
 *    an empty box is no answer — `null`, never `''` or `0`.
 * 3. **The addresses the tabs build are the ones the Texts tab reads back**,
 *    and a hand-edited address degrades to "no thread" rather than a 400.
 * 4. **A month is always one calendar read** (≤ the route's 62 days).
 */

import { describe, expect, it } from 'vitest';
import {
  BOOK_CALENDAR_MAX_DAYS,
  GUEST_TEXT_SUBJECTS,
  GuestEmailCaptureSchema,
  GuestManagerSettingsWriteSchema,
  GuestProfileWriteSchema,
  GuestTextWriteSchema,
  SeatingNoteSchema,
  TO_GO_ACTIONS,
  TO_GO_ACTION_STATUS,
  TO_GO_STATUSES,
  ToGoOrderWriteSchema,
  calendarSpanDays,
  canTransitionToGo,
} from '@jeiger/contracts';

import {
  guestbookQueryOf,
  leadingBlanks,
  monthFromParam,
  monthSpan,
  parseEmailCaptureForm,
  parseGuestManagerSettingsForm,
  parseGuestProfileForm,
  parseGuestTextForm,
  parseShiftCopyForm,
  parseToGoForm,
  parseVisitNoteForm,
  shiftMonth,
  tagsFromLine,
  textSubjectOf,
  textThreadPath,
  toGoActionsFor,
} from '@/lib/guest-manager';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

describe('to-go acts', () => {
  it('offers an act exactly when the owner would take it, for every status', () => {
    for (const status of TO_GO_STATUSES) {
      const offered = toGoActionsFor(status);
      for (const action of TO_GO_ACTIONS) {
        expect(offered.includes(action), `${status} → ${action}`).toBe(
          canTransitionToGo(status, TO_GO_ACTION_STATUS[action]),
        );
      }
    }
    // A collected or cancelled order is finished: nothing to press.
    expect(toGoActionsFor('picked_up')).toEqual([]);
    expect(toGoActionsFor('cancelled')).toEqual([]);
  });
});

describe('the form readers', () => {
  it('reads tags as one comma-separated line, and an empty note as none', () => {
    expect(tagsFromLine(' VIP , nut allergy,, ')).toEqual(['VIP', 'nut allergy']);
    const parsed = parseGuestProfileForm(form({ tags: 'VIP, regular', note: '  ' }));
    expect(parsed).toEqual({ ok: true, data: { tags: ['VIP', 'regular'], note: null } });
    if (parsed.ok) expect(GuestProfileWriteSchema.parse(parsed.data)).toEqual(parsed.data);
    // The schema's own refusal (a tag twice, ignoring case) reaches the host.
    expect(parseGuestProfileForm(form({ tags: 'VIP, vip', note: '' })).ok).toBe(false);
  });

  it('keeps no address the guest did not agree to, and never sends consent: false', () => {
    const refused = parseEmailCaptureForm(form({ email: 'ada@example.com' }));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.failure.fieldErrors[0]?.path).toBe('consent');
    const kept = parseEmailCaptureForm(form({ email: 'ada@example.com', consent: 'on' }));
    expect(kept).toEqual({ ok: true, data: { email: 'ada@example.com', consent: true } });
    if (kept.ok) expect(GuestEmailCaptureSchema.parse(kept.data)).toEqual(kept.data);
    expect(parseEmailCaptureForm(form({ email: 'not an address', consent: 'on' })).ok).toBe(false);
  });

  it('reads an empty visit note as removing it', () => {
    expect(parseVisitNoteForm(form({ note: '' }))).toEqual({ ok: true, data: { note: null } });
    const written = parseVisitNoteForm(form({ note: ' Birthday ' }));
    expect(written).toEqual({ ok: true, data: { note: 'Birthday' } });
    if (written.ok) expect(SeatingNoteSchema.parse(written.data)).toEqual(written.data);
    expect(parseVisitNoteForm(form({ note: 'x'.repeat(1001) })).ok).toBe(false);
  });

  it('reads a text for one subject, and refuses an empty one', () => {
    const parsed = parseGuestTextForm(
      form({ subjectType: 'to_go', subjectId: ID, body: ' Ready at 7 ' }),
    );
    expect(parsed).toEqual({
      ok: true,
      data: { subjectType: 'to_go', subjectId: ID, body: 'Ready at 7' },
    });
    if (parsed.ok) expect(GuestTextWriteSchema.parse(parsed.data)).toEqual(parsed.data);
    expect(parseGuestTextForm(form({ subjectType: 'to_go', subjectId: ID, body: ' ' })).ok).toBe(
      false,
    );
    expect(parseGuestTextForm(form({ subjectType: 'guest', subjectId: ID, body: 'Hi' })).ok).toBe(
      false,
    );
  });

  it('reads a pickup as a wall clock in the listing’s zone, and no phone as none', () => {
    const parsed = parseToGoForm(
      form({
        guestName: 'Ada',
        phone: '',
        items: 'Fish & chips x2',
        pickupAt: '2026-06-10T19:30',
      }),
      'Europe/Madrid',
    );
    expect(parsed).toEqual({
      ok: true,
      data: {
        guestName: 'Ada',
        phone: null,
        items: 'Fish & chips x2',
        // Madrid is UTC+2 in June.
        pickupAt: '2026-06-10T17:30:00.000Z',
      },
    });
    if (parsed.ok) expect(ToGoOrderWriteSchema.parse(parsed.data)).toEqual(parsed.data);
    const noTime = parseToGoForm(form({ guestName: 'Ada', items: 'Soup', pickupAt: '' }), null);
    expect(noTime.ok).toBe(false);
    if (!noTime.ok) expect(noTime.failure.fieldErrors[0]?.path).toBe('pickupAt');
  });

  it('reads auto-remove unticked as off whatever the minutes box says', () => {
    expect(
      parseGuestManagerSettingsForm(form({ autoNoShowMinutes: '45', posProvider: 'none' })),
    ).toEqual({ ok: true, data: { autoNoShowMinutes: null, posProvider: 'none' } });
    const on = parseGuestManagerSettingsForm(
      form({ autoNoShow: 'on', autoNoShowMinutes: '30', posProvider: 'none' }),
    );
    expect(on).toEqual({ ok: true, data: { autoNoShowMinutes: 30, posProvider: 'none' } });
    if (on.ok) expect(GuestManagerSettingsWriteSchema.parse(on.data)).toEqual(on.data);
    // Ticked with no number is a question, never a zero.
    const empty = parseGuestManagerSettingsForm(
      form({ autoNoShow: 'on', autoNoShowMinutes: '', posProvider: 'none' }),
    );
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.failure.fieldErrors[0]?.path).toBe('autoNoShowMinutes');
    // Over the wire ceiling is the schema's refusal.
    expect(
      parseGuestManagerSettingsForm(
        form({ autoNoShow: 'on', autoNoShowMinutes: '241', posProvider: 'none' }),
      ).ok,
    ).toBe(false);
  });

  it('reads a shift copy’s name', () => {
    expect(parseShiftCopyForm(form({ name: ' Late dinner ' }))).toEqual({
      ok: true,
      data: { name: 'Late dinner' },
    });
    expect(parseShiftCopyForm(form({ name: '' })).ok).toBe(false);
  });
});

describe('the Texts tab’s address', () => {
  it('reads back every thread address the other tabs build', () => {
    for (const subjectType of GUEST_TEXT_SUBJECTS) {
      const path = textThreadPath(BUSINESS, { subjectType, subjectId: ID });
      const query = Object.fromEntries(new URL(path, 'https://x.test').searchParams);
      expect(path.startsWith(`/b/${BUSINESS}/reservations/texts?`)).toBe(true);
      expect(textSubjectOf(query)).toEqual({ subjectType, subjectId: ID });
    }
  });

  it('treats a hand-edited address as no thread', () => {
    expect(textSubjectOf({})).toBeNull();
    expect(textSubjectOf({ subject: 'guest', id: ID })).toBeNull();
    expect(textSubjectOf({ subject: 'reservation', id: 'nope' })).toBeNull();
    expect(textSubjectOf({ subject: ['reservation'], id: ID })).toBeNull();
  });
});

describe('the guestbook query', () => {
  it('narrows search and offset to what the route accepts', () => {
    expect(guestbookQueryOf({})).toEqual({ search: undefined, offset: 0 });
    expect(guestbookQueryOf({ q: '  Ada ', offset: '50' })).toEqual({ search: 'Ada', offset: 50 });
    expect(guestbookQueryOf({ q: ' ', offset: '-3' })).toEqual({ search: undefined, offset: 0 });
    expect(guestbookQueryOf({ q: 'x'.repeat(200) }).search).toHaveLength(80);
  });
});

describe('the calendar month', () => {
  it('reads a month or falls back to the one today is in', () => {
    expect(monthFromParam('2026-02', '2026-09-28')).toBe('2026-02');
    expect(monthFromParam('2026-13', '2026-09-28')).toBe('2026-09');
    expect(monthFromParam('soon', '2026-09-28')).toBe('2026-09');
    expect(monthFromParam(undefined, '2026-09-28')).toBe('2026-09');
  });

  it('spans every day of a month, leap years and December included, in one read', () => {
    expect(monthSpan('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(monthSpan('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthSpan('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    for (let month = 1; month <= 12; month += 1) {
      const span = monthSpan(`2026-${String(month).padStart(2, '0')}`);
      expect(calendarSpanDays(span.from, span.to)).toBeLessThanOrEqual(BOOK_CALENDAR_MAX_DAYS);
    }
  });

  it('steps across a year and lays the first on its weekday, Monday first', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(leadingBlanks('2026-06-01')).toBe(0); // a Monday
    expect(leadingBlanks('2026-09-01')).toBe(1); // a Tuesday
    expect(leadingBlanks('2026-11-01')).toBe(6); // a Sunday
  });
});
