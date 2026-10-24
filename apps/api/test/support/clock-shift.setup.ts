/**
 * TASK-165 — run the suite as if today were `JEIGER_CLOCK_SHIFT_DAYS` days
 * from now, to flush tests that pin a `NOW` while the code under test reads
 * the real clock (#147: a 30-day window ran out on 2026-10-24 and every API
 * unit run went red that noon).
 *
 * `Date` is replaced by a subclass whose `now()` and no-argument constructor
 * add the offset. It keeps ticking — `vi.setSystemTime` without fake timers
 * would freeze it, and tests that measure an elapsed time would fail for that
 * rather than for a date bomb. Fake timers installed by a test start from the
 * shifted `Date.now()`, and `vi.useRealTimers()` restores this class.
 *
 * Unset or `0` — every ordinary run — nothing is replaced. The weekly CI job
 * sets it (ci.yml `clock-shift`).
 */

const days = Number(process.env['JEIGER_CLOCK_SHIFT_DAYS'] ?? '0');

if (!Number.isFinite(days)) {
  throw new Error(`JEIGER_CLOCK_SHIFT_DAYS must be a number of days, not "${String(days)}"`);
}

if (days !== 0) {
  const RealDate = globalThis.Date;
  const offset = days * 86_400_000;

  class ShiftedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }

    static override now(): number {
      return RealDate.now() + offset;
    }
  }

  globalThis.Date = ShiftedDate as DateConstructor;
}
