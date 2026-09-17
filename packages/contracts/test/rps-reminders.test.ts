/**
 * `rpsReminderSchedule` — `RPS-4`'s "countdown reminders (e.g., T-10, T-1)".
 *
 * Swept rather than sampled: every window length from 1 to 90 minutes against
 * every offset set drawn from a small alphabet, with `now` at the open, in the
 * middle and past the close. The invariants are what the scheduler, the
 * cancel-on-commit path and the delivery re-check all rely on.
 */

import { describe, expect, it } from 'vitest';

import {
  RPS_PLAY_DEEP_LINK_TEMPLATE,
  RPS_REMINDER_MAX_OFFSET_MINUTES,
  rpsReminderSchedule,
} from '../src/rps.js';
import { DeepLinkTemplateSchema } from '../src/notifications.js';
import { buildDeepLinks } from '../src/deep-links.js';

const MINUTE = 60_000;
const OPEN = new Date('2026-09-17T12:00:00.000Z');

const at = (minutes: number): Date => new Date(OPEN.getTime() + minutes * MINUTE);

describe('rpsReminderSchedule — the PDD §21 default', () => {
  it('schedules T-10 then T-1 in a 30-minute window opened now', () => {
    const slots = rpsReminderSchedule({
      opensAt: OPEN,
      closesAt: at(30),
      offsetsMinutes: [10, 1],
      now: OPEN,
    });
    expect(slots).toEqual([
      { offsetMinutes: 10, fireAt: at(20) },
      { offsetMinutes: 1, fireAt: at(29) },
    ]);
  });

  it('drops an offset as long as the window, which would fire at the open', () => {
    const slots = rpsReminderSchedule({
      opensAt: OPEN,
      closesAt: at(10),
      offsetsMinutes: [10, 1],
      now: OPEN,
    });
    expect(slots.map((slot) => slot.offsetMinutes)).toEqual([1]);
  });

  it('drops a reminder that is already due when the window is opened late', () => {
    const slots = rpsReminderSchedule({
      opensAt: OPEN,
      closesAt: at(30),
      offsetsMinutes: [10, 1],
      now: at(25),
    });
    expect(slots.map((slot) => slot.offsetMinutes)).toEqual([1]);
  });

  it('ignores duplicates, zero, negatives, fractions and absurd offsets', () => {
    const slots = rpsReminderSchedule({
      opensAt: OPEN,
      closesAt: at(30),
      offsetsMinutes: [1, 10, 10, 0, -5, 2.5, RPS_REMINDER_MAX_OFFSET_MINUTES + 1],
      now: OPEN,
    });
    expect(slots.map((slot) => slot.offsetMinutes)).toEqual([10, 1]);
  });

  it('schedules nothing for an empty configuration', () => {
    expect(
      rpsReminderSchedule({ opensAt: OPEN, closesAt: at(30), offsetsMinutes: [], now: OPEN }),
    ).toEqual([]);
  });
});

describe('rpsReminderSchedule — swept invariants', () => {
  const alphabet = [1, 2, 5, 10, 15, 30, 45, 60];
  const offsetSets: number[][] = [];
  // Every subset of the alphabet: 256 sets.
  for (let mask = 0; mask < 1 << alphabet.length; mask += 1) {
    offsetSets.push(alphabet.filter((_, index) => (mask & (1 << index)) !== 0));
  }

  it('every slot lies strictly inside the window and after now, earliest first, unique', () => {
    // Violations are collected and asserted once: 92,160 cases with an
    // `expect` per property is several hundred thousand matcher calls, which
    // measures the matcher rather than the rule.
    const violations: string[] = [];
    let checked = 0;
    for (let windowMinutes = 1; windowMinutes <= 90; windowMinutes += 1) {
      const closesAt = at(windowMinutes);
      const close = closesAt.getTime();
      // -5: a clock behind the window's own open — the only case in which the
      // "strictly after it opened" rule is not already implied by "after now".
      for (const nowMinutes of [-5, 0, Math.floor(windowMinutes / 2), windowMinutes + 1]) {
        const now = at(nowMinutes).getTime();
        for (const offsetsMinutes of offsetSets) {
          const slots = rpsReminderSchedule({
            opensAt: OPEN,
            closesAt,
            offsetsMinutes,
            now: new Date(now),
          });
          const label = `window=${String(windowMinutes)} now=${String(nowMinutes)} offsets=${offsetsMinutes.join(',')}`;
          const times = slots.map((slot) => slot.fireAt.getTime());

          for (const slot of slots) {
            const fire = slot.fireAt.getTime();
            if (fire <= OPEN.getTime() || fire <= now || fire >= close) {
              violations.push(`${label}: ${String(slot.offsetMinutes)} outside the window`);
            }
            if (fire !== close - slot.offsetMinutes * MINUTE) {
              violations.push(`${label}: ${String(slot.offsetMinutes)} fires at the wrong instant`);
            }
            if (!offsetsMinutes.includes(slot.offsetMinutes)) {
              violations.push(`${label}: ${String(slot.offsetMinutes)} was not configured`);
            }
          }
          if (new Set(times).size !== times.length) violations.push(`${label}: duplicate slot`);
          if (times.some((time, index) => index > 0 && time < (times[index - 1] ?? 0))) {
            violations.push(`${label}: not earliest first`);
          }

          // Completeness: an offset is dropped only when a rule says so.
          const expected = offsetsMinutes
            .filter((offset) => {
              const fire = close - offset * MINUTE;
              return fire > OPEN.getTime() && fire > now;
            })
            .toSorted((a, b) => a - b)
            .join(',');
          const actual = slots
            .map((slot) => slot.offsetMinutes)
            .toSorted((a, b) => a - b)
            .join(',');
          if (expected !== actual)
            violations.push(`${label}: kept [${actual}], expected [${expected}]`);
          checked += 1;
        }
      }
    }
    expect(violations).toEqual([]);
    expect(checked).toBe(90 * 4 * 256);
  });
});

describe('RPS_PLAY_DEEP_LINK_TEMPLATE', () => {
  it('is a valid stored template that renders to both PDD §12 surfaces', () => {
    expect(DeepLinkTemplateSchema.safeParse(RPS_PLAY_DEEP_LINK_TEMPLATE).success).toBe(true);
    const gameId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const path = RPS_PLAY_DEEP_LINK_TEMPLATE.replace('{{gameId}}', gameId);
    expect(buildDeepLinks(path, 'jeiger', 'https://jeiger.app')).toEqual({
      web: `https://jeiger.app/play/${gameId}`,
      app: `jeiger://play/${gameId}`,
    });
  });
});
