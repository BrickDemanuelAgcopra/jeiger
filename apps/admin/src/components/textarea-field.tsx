/**
 * A labelled `<textarea>` with a hint and an error, wired the way `@jeiger/ui`'s
 * `Input` wires its own (`aria-describedby`, `aria-invalid`, the error as an
 * alert) — the design system has no multi-line field, and the experiment and
 * Bee editors (TASK-105d) each need several. Labelled by `htmlFor`, with the
 * hint outside the label, so the accessible name is the label alone (P90e).
 */

export function TextareaField({
  id,
  name,
  label,
  hint,
  error,
  defaultValue,
  rows = 3,
  maxLength,
  mono = false,
  disabled = false,
}: {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly hint?: React.ReactNode;
  readonly error?: string;
  readonly defaultValue?: string;
  readonly rows?: number;
  readonly maxLength?: number;
  readonly mono?: boolean;
  readonly disabled?: boolean;
}): React.JSX.Element {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = error === undefined ? (hint === undefined ? undefined : hintId) : errorId;
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="type-caption text-foreground-muted">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={rows}
        maxLength={maxLength}
        defaultValue={defaultValue}
        disabled={disabled}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy}
        className={`w-full rounded-card border bg-surface p-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          error === undefined ? 'border-border' : 'border-danger'
        } ${mono ? 'font-mono' : ''}`}
      />
      {error === undefined ? (
        hint === undefined ? null : (
          <span id={hintId} className="type-caption text-foreground-subtle">
            {hint}
          </span>
        )
      ) : (
        <span id={errorId} role="alert" className="type-caption text-danger">
          {error}
        </span>
      )}
    </div>
  );
}
