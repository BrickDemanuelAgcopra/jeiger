/**
 * TASK-165 — run a test suite on another day than today, to flush tests that
 * pin a date while the code under them reads the real clock (#147: a 30-day
 * window ran out on 2026-10-24 and every API unit run went red that noon), or
 * that write a local wall-clock time as a fixed `Z` instant (#145: 11:30Z was
 * 12:30 in London only until the clocks went back on 2026-10-25).
 *
 *   JEIGER_CLOCK_SHIFT_DAYS=60          today + 60 days
 *   JEIGER_CLOCK_AT=2026-10-26T12:00Z   that instant (combine with TZ=… for DST)
 *
 * `Date` is replaced by a subclass whose `now()` and no-argument constructor
 * add the offset. It keeps ticking — `vi.setSystemTime` without fake timers
 * would freeze it, and a test measuring an elapsed time would fail for that
 * rather than for a date. Fake timers a test installs start from the shifted
 * `Date.now()`; `vi.useRealTimers()` restores this class. `performance` is not
 * shifted.
 *
 * Neither variable set — every ordinary run — nothing is replaced. Plain
 * JavaScript with no imports, so Vitest (api, web) and Jest (mobile) both load
 * it as a setup file. Weekly in CI: .github/workflows/clock-shift.yml.
 */

const DAY = 86_400_000;
const days = Number(process.env.JEIGER_CLOCK_SHIFT_DAYS ?? '0');
const at = process.env.JEIGER_CLOCK_AT;

if (!Number.isFinite(days)) {
  throw new Error(
    `JEIGER_CLOCK_SHIFT_DAYS must be a number of days, not "${process.env.JEIGER_CLOCK_SHIFT_DAYS}"`,
  );
}

const RealDate = globalThis.Date;
let offset = days * DAY;
if (at !== undefined && at !== '') {
  const target = RealDate.parse(at);
  if (Number.isNaN(target)) throw new Error(`JEIGER_CLOCK_AT is not a date: "${at}"`);
  offset += target - RealDate.now();
}

if (offset !== 0 && !RealDate.__jeigerClockShifted) {
  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }

    static now() {
      return RealDate.now() + offset;
    }
  }
  Object.defineProperty(ShiftedDate, '__jeigerClockShifted', { value: true });
  globalThis.Date = ShiftedDate;
}
