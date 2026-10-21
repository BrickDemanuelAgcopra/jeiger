/**
 * The glow the glass floats over (TASK-117u, ADR-012 §6; Glass v2, owner
 * 2026-10-21).
 *
 * The design's atmosphere gradients, held to the viewport so every page —
 * however long — has colour behind its glass to blur: the UV glow above, a
 * second UV glow at the left half-way down (`uv-glow-low`, Glass v2) and the
 * horizon (ember) glow below, on the page colour, which this layer repaints
 * over the body's own scrolling glow. Decoration only: hidden from assistive
 * technology and from the pointer, and behind everything (`-z-10` under a body
 * whose background is the root canvas).
 */
export function GlassBackdrop(): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      data-slot="glass-backdrop"
      className="pointer-events-none fixed inset-0 -z-10 bg-canvas"
    >
      <div className="absolute inset-0 bg-(image:--gradient-uv-glow) bg-no-repeat" />
      <div className="absolute inset-0 bg-(image:--gradient-uv-glow-low) bg-no-repeat" />
      <div className="absolute inset-0 bg-(image:--gradient-horizon-glow) bg-no-repeat" />
    </div>
  );
}
