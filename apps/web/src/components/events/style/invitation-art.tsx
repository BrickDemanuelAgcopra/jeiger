/**
 * The Invitation Style's poster artwork (TASK-172 · `EVT-15`; PRD §12 q1272).
 *
 * Original SVG, drawn for JEIGER — no stock images, so nothing to license and
 * no media row to moderate. Each piece is a square drawn in two colours the
 * style supplies (`--invite-accent` for the shapes, `--invite-fg` for lines),
 * so every template recolours to whatever colour the event chose and keeps
 * its contrast. Decorative: the poster sits beside the event's title, which
 * says what the event is, so the SVG is `aria-hidden`.
 */

import type { InvitationArt } from '@jeiger/contracts';

const ACCENT = 'var(--invite-accent)';
const LINE = 'var(--invite-fg)';

function Balloons(): React.JSX.Element {
  return (
    <>
      <ellipse cx="34" cy="38" rx="16" ry="20" fill={ACCENT} />
      <ellipse cx="62" cy="30" rx="16" ry="20" fill={ACCENT} opacity="0.75" />
      <ellipse cx="50" cy="52" rx="14" ry="18" fill={ACCENT} opacity="0.55" />
      <path
        d="M34 58 Q38 74 46 92 M62 50 Q58 72 50 92 M50 70 L50 92"
        stroke={LINE}
        strokeWidth="1.5"
        fill="none"
      />
    </>
  );
}

function Candles(): React.JSX.Element {
  return (
    <>
      {[28, 50, 72].map((x, index) => (
        <g key={x}>
          <rect
            x={x - 5}
            y={40 + index * 6}
            width="10"
            height={44 - index * 6}
            rx="2"
            fill={ACCENT}
          />
          <path
            d={`M${x} ${32 + index * 6} q4 -6 0 -12 q-4 6 0 12`}
            fill={ACCENT}
            opacity="0.7"
            stroke={LINE}
            strokeWidth="1"
          />
        </g>
      ))}
      <path d="M14 86 H86" stroke={LINE} strokeWidth="2" />
    </>
  );
}

function Blanket(): React.JSX.Element {
  return (
    <>
      <path d="M14 62 L50 44 L86 62 L50 80 Z" fill={ACCENT} />
      <path
        d="M23 57.5 L59 75.5 M32 53 L68 71 M41 48.5 L77 66.5 M23 66.5 L59 48.5 M32 71 L68 53 M41 75.5 L77 57.5"
        stroke={LINE}
        strokeWidth="1"
        opacity="0.6"
      />
      <circle cx="72" cy="26" r="9" fill={ACCENT} opacity="0.6" />
    </>
  );
}

function Dice(): React.JSX.Element {
  return (
    <>
      <rect
        x="18"
        y="30"
        width="34"
        height="34"
        rx="6"
        fill={ACCENT}
        transform="rotate(-10 35 47)"
      />
      <rect
        x="50"
        y="42"
        width="32"
        height="32"
        rx="6"
        fill={ACCENT}
        opacity="0.7"
        transform="rotate(12 66 58)"
      />
      {[
        [28, 40],
        [42, 52],
        [35, 46],
        [60, 52],
        [72, 64],
      ].map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="2.6" fill={LINE} />
      ))}
    </>
  );
}

function Glasses(): React.JSX.Element {
  return (
    <>
      <path d="M26 24 H46 L42 52 Q36 58 30 52 Z" fill={ACCENT} />
      <path d="M54 24 H74 L70 52 Q64 58 58 52 Z" fill={ACCENT} opacity="0.7" />
      <path d="M36 56 V80 M28 80 H44 M64 56 V80 M56 80 H72" stroke={LINE} strokeWidth="2" />
      <path d="M44 18 L50 10 M50 18 L56 10" stroke={LINE} strokeWidth="1.5" />
    </>
  );
}

function Rocket(): React.JSX.Element {
  return (
    <>
      <path d="M50 12 Q66 30 62 62 H38 Q34 30 50 12 Z" fill={ACCENT} />
      <circle cx="50" cy="38" r="7" fill="none" stroke={LINE} strokeWidth="2" />
      <path d="M38 52 L26 70 L38 64 M62 52 L74 70 L62 64" fill={ACCENT} opacity="0.7" />
      <path d="M44 66 Q50 86 56 66" fill={ACCENT} opacity="0.5" stroke={LINE} strokeWidth="1" />
    </>
  );
}

const ART: Record<InvitationArt, () => React.JSX.Element> = {
  balloons: Balloons,
  candles: Candles,
  blanket: Blanket,
  dice: Dice,
  glasses: Glasses,
  rocket: Rocket,
};

export function InvitationArtwork({
  art,
  className,
}: {
  readonly art: InvitationArt;
  readonly className?: string;
}): React.JSX.Element {
  const Piece = ART[art];
  return (
    <svg
      viewBox="0 0 100 100"
      className={className}
      aria-hidden="true"
      focusable="false"
      data-art={art}
    >
      <Piece />
    </svg>
  );
}
