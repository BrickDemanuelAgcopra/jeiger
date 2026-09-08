import { cn } from '../lib/cn.js';

export interface CountdownRingProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  /** Cycle length in seconds — `rps.cycle_minutes × 60` (PDD §21), never assumed here. */
  total: number;
  /** Seconds left. Clamped, so a late tick cannot draw a negative arc. */
  remaining: number;
  size?: number;
  stroke?: number;
  tone?: 'ember' | 'uv';
  /** Caption under the clock. `null` hides it. */
  label?: string | null;
  /**
   * What the timer announces, if the caption does not compose into a sentence.
   *
   * The default is "{clock} remaining in the {label}", which reads correctly for
   * a noun phrase ("the pick window", "the grace period") and badly for the
   * design's own verb-phrase captions ("in the to commit"). The clock is
   * prepended either way, so a caller supplies only the tail.
   */
  announce?: string;
}

/** Below this fraction the ring turns danger — the last tenth of the window. */
const URGENT_FRACTION = 0.1;

/**
 * The pick-window ring for a Rock-Paper-Scissors cycle (PDD §9).
 *
 * The web half of `packages/ui-native/src/game/CountdownRing.tsx`, with the
 * same props and the same rules.
 *
 * **This is display only.** The deadline lives in Postgres `rps_cycles` with a
 * Redis TTL, and a BullMQ job resolves a forfeit whether or not any client is
 * connected — the room is a view, not the truth. A ring that has run out means
 * nothing until the server says so.
 *
 * The remaining time is announced as text as well as drawn, because an arc
 * conveys nothing to a screen reader, and it is a polite live region so the
 * countdown does not interrupt every second.
 */
export function CountdownRing({
  total,
  remaining,
  size = 160,
  stroke = 8,
  tone = 'ember',
  label = 'pick window',
  announce,
  className,
  ...props
}: CountdownRingProps) {
  const seconds = Math.max(0, Math.min(remaining, total));
  const fraction = total > 0 ? seconds / total : 0;
  const urgent = fraction < URGENT_FRACTION;

  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  const secs = String(Math.floor(seconds % 60)).padStart(2, '0');
  const clock = `${minutes}:${secs}`;

  return (
    <div
      data-slot="countdown-ring"
      role="timer"
      aria-live="polite"
      aria-label={`${clock} ${announce ?? (label ? `remaining in the ${label}` : 'remaining')}`}
      className={cn('relative grid place-items-center', className)}
      style={{ width: size, height: size }}
      {...props}
    >
      <svg aria-hidden width={size} height={size} className="absolute -rotate-90" focusable={false}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={stroke}
          className="fill-none stroke-surface-sunken"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - fraction)}
          className={cn(
            'fill-none transition-[stroke-dashoffset] duration-(--dur-base) motion-reduce:transition-none',
            urgent ? 'stroke-danger' : tone === 'uv' ? 'stroke-uv' : 'stroke-brand',
          )}
        />
      </svg>

      <div aria-hidden className="grid place-items-center gap-1">
        <span
          className="font-mono font-semibold tracking-tight text-foreground"
          style={{ fontSize: Math.round(size * 0.24), lineHeight: 1 }}
        >
          {clock}
        </span>
        {label ? <span className="type-label text-foreground-subtle">{label}</span> : null}
      </div>
    </div>
  );
}
