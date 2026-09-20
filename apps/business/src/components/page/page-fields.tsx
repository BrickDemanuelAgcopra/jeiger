'use client';

/**
 * The controls the page, post and album editors share (P82b · `PAGE-1`).
 *
 * Each exists because the same control is drawn on three screens and a second
 * copy could drift:
 *
 * - {@link CtaFields} — a custom call to action is a **label over an action**,
 *   never a URL (PRD §12 q503). The options come from `CUSTOM_CTA_ACTIONS`, the
 *   closed catalogue minus `save` and `share`, which are the page's own chrome.
 *   There is deliberately no address box to fill in.
 * - {@link PhotoPicker} and {@link PhotoChecklist} — a logo, a slideshow and an
 *   album's photos all have to be the listing's **own** media, and the API
 *   refuses an id from anywhere else. So the control offers the gallery rather
 *   than an upload; uploading happens on the Photos page, where the `MED-1`
 *   pipeline already lives.
 *
 * A listing with no photos gets a sentence rather than an empty `<select>`: the
 * answer to "why can I not choose a logo?" is "you have no photos", and a
 * control that offers nothing does not say that.
 *
 * ## The photos arrive already resolved
 *
 * {@link PhotoOption} is a flat `{ id, label, thumbnail }`, built by the Server
 * Component from `thumbnailUrl` in `lib/server/media.ts`. A client component
 * cannot import that file — it is `server-only`, and `server-boundary.test.ts`
 * enforces it — and the alternative, a second variant-ladder implementation
 * here, is exactly the drift these components exist to avoid.
 */

import { CUSTOM_CTA_ACTIONS, type BusinessAction } from '@jeiger/contracts';
import { Input, Select } from '@jeiger/ui';

/** One of the owner's photos, resolved for display by the page that read it. */
export interface PhotoOption {
  readonly id: string;
  readonly label: string;
  readonly thumbnail?: string;
}

export function fieldError(
  errors: readonly { readonly path: string; readonly message: string }[] | undefined,
  path: string,
): string | undefined {
  return errors?.find((error) => error.path === path)?.message;
}

/** A message bound to a control that has no `error` prop of its own. */
export function FieldNote({ message }: { readonly message?: string }): React.JSX.Element | null {
  if (message === undefined) return null;
  return (
    <p role="alert" className="text-sm text-danger">
      {message}
    </p>
  );
}

export function CtaFields({
  action,
  label,
  copy,
  errors,
}: {
  readonly action: BusinessAction | null;
  readonly label: string | null;
  readonly copy: {
    readonly action: string;
    readonly none: string;
    readonly label: string;
    readonly hint?: string;
    readonly options: Readonly<Record<string, string>>;
  };
  readonly errors?: readonly { readonly path: string; readonly message: string }[];
}): React.JSX.Element {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Select
          name="ctaAction"
          label={copy.action}
          defaultValue={action ?? ''}
          {...(copy.hint === undefined ? {} : { hint: copy.hint })}
          options={[
            { value: '', label: copy.none },
            ...CUSTOM_CTA_ACTIONS.map((value) => ({
              value,
              label: copy.options[value] ?? value,
            })),
          ]}
        />
        <FieldNote {...propOf(fieldError(errors, 'cta.action'))} />
      </div>
      <Input
        name="ctaLabel"
        label={copy.label}
        maxLength={40}
        defaultValue={label ?? ''}
        {...propOf(fieldError(errors, 'cta.label') ?? fieldError(errors, 'cta'), 'error')}
      />
    </div>
  );
}

/** One photo out of the gallery, or none. */
export function PhotoPicker({
  name,
  label,
  hint,
  emptyMessage,
  noneLabel,
  photos,
  selected,
  error,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly emptyMessage: string;
  readonly noneLabel: string;
  readonly photos: readonly PhotoOption[];
  readonly selected: string | null;
  readonly error?: string;
}): React.JSX.Element {
  if (photos.length === 0) {
    return <p className="text-sm text-foreground-muted">{emptyMessage}</p>;
  }

  return (
    <div className="space-y-1.5">
      <Select
        name={name}
        label={label}
        {...(hint === undefined ? {} : { hint })}
        defaultValue={selected ?? ''}
        options={[
          { value: '', label: noneLabel },
          ...photos.map((photo) => ({ value: photo.id, label: photo.label })),
        ]}
      />
      <FieldNote {...propOf(error)} />
    </div>
  );
}

/** Several photos out of the gallery, in gallery order. */
export function PhotoChecklist({
  name,
  legend,
  hint,
  emptyMessage,
  photos,
  selected,
}: {
  readonly name: string;
  readonly legend: string;
  readonly hint: string;
  readonly emptyMessage: string;
  readonly photos: readonly PhotoOption[];
  readonly selected: readonly string[];
}): React.JSX.Element {
  if (photos.length === 0) {
    return <p className="text-sm text-foreground-muted">{emptyMessage}</p>;
  }

  const chosen = new Set(selected);

  return (
    <fieldset className="space-y-2">
      <legend className="type-label">{legend}</legend>
      <p className="text-sm text-foreground-muted">{hint}</p>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {photos.map((photo) => {
          const id = `${name}-${photo.id}`;
          return (
            <li
              key={photo.id}
              className="flex items-center gap-2 rounded-md border border-border p-2"
            >
              <input
                id={id}
                type="checkbox"
                name={name}
                value={photo.id}
                defaultChecked={chosen.has(photo.id)}
                className="size-4"
              />
              <label htmlFor={id} className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                <Thumbnail photo={photo} />
                <span className="truncate">{photo.label}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

export function Thumbnail({ photo }: { readonly photo: PhotoOption }): React.JSX.Element | null {
  if (photo.thumbnail === undefined) return null;
  return (
    /*
     * A plain `<img>`, not `next/image`: the media CDN origin is an operator's
     * `remotePatterns` decision, and a photo on a host nobody allow-listed
     * should simply not show rather than fail the whole render. The consumer
     * page makes the same call for the same reason.
     */
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={photo.thumbnail}
      alt=""
      width={40}
      height={40}
      loading="lazy"
      decoding="async"
      className="size-10 shrink-0 rounded object-cover"
    />
  );
}

/** The gallery as `<option>`s, for a row inside a repeated list. */
export function photoOptions(
  photos: readonly PhotoOption[],
  noneLabel: string,
): readonly { readonly value: string; readonly label: string }[] {
  return [
    { value: '', label: noneLabel },
    ...photos.map((photo) => ({ value: photo.id, label: photo.label })),
  ];
}

/**
 * `{ error: message }` or `{}`.
 *
 * `exactOptionalPropertyTypes` is on, so passing `error={undefined}` to a prop
 * declared `error?: string` is a type error — the property has to be absent.
 */
function propOf(value: string | undefined, key = 'message'): Record<string, string> {
  return value === undefined ? {} : { [key]: value };
}
