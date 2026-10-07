/**
 * A native `<select>` for a GET filter form (TASK-106l): it submits an empty
 * value for "any", which a Radix select cannot hold, and is labelled by
 * `htmlFor` so the chosen option is not folded into its name (P101f).
 */

export function FilterSelect({
  id,
  name,
  label,
  value,
  any,
  options,
}: {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly value: string | undefined;
  /** The empty option's words, e.g. "every state". */
  readonly any: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}): React.JSX.Element {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="type-caption text-foreground-muted">
        {label}
      </label>
      <select
        id={id}
        name={name}
        defaultValue={value ?? ''}
        className="h-9 rounded-card border border-border bg-surface px-2 text-sm"
      >
        <option value="">{any}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
