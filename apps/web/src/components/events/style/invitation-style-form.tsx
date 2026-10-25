'use client';

/**
 * The Invitation Style editor on a Meetup's edit page (TASK-172 · `EVT-15`;
 * PRD §12 q1261, q1272, q1273).
 *
 * A live preview on top — the same `InvitationStyleFrame` the event page
 * draws — and below it the choices: a template from the library (filtered by
 * occasion and mood), a colour (a preset, or a custom hue), a font, an effect,
 * and a custom poster. The text colour is never offered: it is computed from
 * the background (`resolveColours`), so whatever is picked stays readable.
 *
 * A custom hue or poster needs `event.invitation_style.custom` (`custom`);
 * without it they are shown, disabled, with the reason, rather than hidden —
 * the plan sells them. A poster is uploaded through `/api/media` with
 * `purpose=poster` (square, an animation kept) to this event, and previewed
 * from the file the person picked until it is saved.
 */

import { useActionState, useEffect, useId, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import {
  INVITATION_EFFECTS,
  INVITATION_FONTS,
  INVITATION_MOODS,
  INVITATION_OCCASIONS,
  INVITATION_PALETTE_COLOURS,
  INVITATION_PALETTES,
  resolveColours,
  type EventInvitationStyle,
  type InvitationEffect,
  type InvitationFont,
  type InvitationMood,
  type InvitationOccasion,
  type InvitationPaletteId,
  type InvitationPoster,
  type InvitationTemplate,
} from '@jeiger/contracts';

import { saveInvitationStyle } from '@/actions/style.actions';
import { EventFields } from '@/components/events/event-fields';
import { InvitationArtwork } from '@/components/events/style/invitation-art';
import {
  INVITATION_FONT_VARIABLES,
  InvitationStyleFrame,
} from '@/components/events/style/invitation-style-frame';
import { FormError } from '@/components/forms/form-parts';
import { readCsrfCookie } from '@/lib/client/csrf-client';
import { CSRF_HEADER } from '@/lib/csrf-field';

const DEFAULT_HUE = 200;

export function InvitationStyleForm({
  csrf,
  eventId,
  title,
  current,
  templates,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly title: string;
  readonly current: EventInvitationStyle;
  readonly templates: readonly InvitationTemplate[];
}): React.JSX.Element {
  const t = useTranslations('events.style');
  const router = useRouter();
  const id = useId();
  const saved = current.style;

  const [templateId, setTemplateId] = useState<string | null>(saved?.templateId ?? null);
  const [palette, setPalette] = useState<InvitationPaletteId | null>(
    saved === null ? 'ember' : saved.palette,
  );
  const [hue, setHue] = useState<number | null>(saved?.customHue ?? null);
  const [font, setFont] = useState<InvitationFont>(saved?.font ?? 'modern');
  const [effect, setEffect] = useState<InvitationEffect>(saved?.effect ?? 'none');
  const [poster, setPoster] = useState<InvitationPoster>(saved?.poster ?? { kind: 'none' });
  const [posterMediaId, setPosterMediaId] = useState<string | null>(
    saved?.poster.kind === 'media' ? saved.poster.mediaId : null,
  );
  const [uploading, setUploading] = useState<'idle' | 'uploading' | 'failed'>('idle');
  const [occasion, setOccasion] = useState<InvitationOccasion | 'all'>('all');
  const [mood, setMood] = useState<InvitationMood | 'all'>('all');
  const [result, save, saving] = useActionState(saveInvitationStyle, undefined);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  const colours = resolveColours({ palette, customHue: palette === null ? hue : null });
  const shown = useMemo(
    () =>
      templates.filter(
        (template) =>
          (occasion === 'all' || template.occasion === occasion) &&
          (mood === 'all' || template.moods.includes(mood)),
      ),
    [templates, occasion, mood],
  );

  const pickTemplate = (template: InvitationTemplate): void => {
    setTemplateId(template.id);
    setPalette(template.palette);
    setHue(null);
    setFont(template.font);
    setEffect(template.effect);
    if (posterMediaId === null) setPoster({ kind: 'art', art: template.art });
  };

  const uploadPoster = async (file: File): Promise<void> => {
    setUploading('uploading');
    const body = new FormData();
    body.set('ownerType', 'event');
    body.set('ownerId', eventId);
    body.set('purpose', 'poster');
    body.set('file', file);
    try {
      const response = await fetch('/api/media', {
        method: 'POST',
        body,
        headers: { [CSRF_HEADER]: readCsrfCookie() },
      });
      if (!response.ok) {
        setUploading('failed');
        return;
      }
      const created = (await response.json()) as { id: string };
      setPosterMediaId(created.id);
      setPoster({
        kind: 'media',
        mediaId: created.id,
        url: URL.createObjectURL(file),
        animatedUrl: null,
      });
      setUploading('idle');
    } catch {
      setUploading('failed');
    }
  };

  const removePoster = (): void => {
    setPosterMediaId(null);
    const template = templates.find((item) => item.id === templateId);
    setPoster(template === undefined ? { kind: 'none' } : { kind: 'art', art: template.art });
  };

  return (
    <div className="flex flex-col gap-6" data-testid="invitation-style-form">
      <section aria-label={t('previewLabel')} className="flex flex-col gap-2">
        <h3 className="type-label">{t('previewHeading')}</h3>
        <InvitationStyleFrame
          look={{ poster, ...colours, font, effect }}
          posterLabel={t('posterAlt', { title })}
        >
          <h2 className="type-h2">{title}</h2>
          <p className="text-sm">{t('previewLine')}</p>
        </InvitationStyleFrame>
      </section>

      <form action={save} className="flex flex-col gap-6" aria-label={t('formLabel')}>
        <EventFields csrf={csrf} eventId={eventId} />
        <input type="hidden" name="templateId" value={templateId ?? ''} />
        <input type="hidden" name="posterMediaId" value={posterMediaId ?? ''} />
        <input type="hidden" name="palette" value={palette ?? ''} />
        <input
          type="hidden"
          name="customHue"
          value={palette === null ? String(hue ?? DEFAULT_HUE) : ''}
        />
        <input type="hidden" name="font" value={font} />
        <input type="hidden" name="effect" value={effect} />

        <fieldset className="flex flex-col gap-3">
          <legend className="type-label">{t('templatesHeading')}</legend>
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1 text-sm">
              {t('occasionLabel')}
              <select
                className="rounded-md border border-border bg-transparent p-2"
                value={occasion}
                onChange={(event) => setOccasion(event.target.value as InvitationOccasion | 'all')}
              >
                <option value="all">{t('any')}</option>
                {INVITATION_OCCASIONS.map((value) => (
                  <option key={value} value={value}>
                    {t(`occasion.${value}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t('moodLabel')}
              <select
                className="rounded-md border border-border bg-transparent p-2"
                value={mood}
                onChange={(event) => setMood(event.target.value as InvitationMood | 'all')}
              >
                <option value="all">{t('any')}</option>
                {INVITATION_MOODS.map((value) => (
                  <option key={value} value={value}>
                    {t(`mood.${value}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {shown.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('noTemplates')}</p>
          ) : (
            <ul
              className="grid grid-cols-2 gap-3 sm:grid-cols-3"
              aria-label={t('templatesHeading')}
            >
              {shown.map((template) => {
                const look = INVITATION_PALETTE_COLOURS[template.palette];
                const chosen = template.id === templateId;
                return (
                  <li key={template.id}>
                    <button
                      type="button"
                      aria-pressed={chosen}
                      onClick={() => pickTemplate(template)}
                      className={`flex w-full flex-col items-center gap-1 rounded-xl border p-2 text-sm ${chosen ? 'border-brand ring-2 ring-brand' : 'border-border'}`}
                      style={
                        {
                          '--invite-accent': look.accent,
                          '--invite-fg': resolveColours({
                            palette: template.palette,
                            customHue: null,
                          }).foreground,
                        } as React.CSSProperties
                      }
                    >
                      <span
                        className="block aspect-square w-full rounded-lg p-2"
                        style={{ backgroundColor: look.background }}
                      >
                        <InvitationArtwork art={template.art} className="size-full" />
                      </span>
                      {t(`occasion.${template.occasion}`)}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="type-label">{t('colourHeading')}</legend>
          <div className="flex flex-wrap gap-2">
            {INVITATION_PALETTES.map((value) => (
              <label
                key={value}
                className={`size-9 cursor-pointer rounded-full border-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring ${palette === value ? 'border-foreground' : 'border-transparent'}`}
                style={{ backgroundColor: INVITATION_PALETTE_COLOURS[value].background }}
              >
                <input
                  type="radio"
                  name={`${id}-palette`}
                  className="sr-only"
                  checked={palette === value}
                  onChange={() => {
                    setPalette(value);
                    setHue(null);
                  }}
                />
                <span className="sr-only">{t(`palette.${value}`)}</span>
              </label>
            ))}
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-hue`} className="text-sm">
              {t('customHueLabel')}
            </label>
            <input
              id={`${id}-hue`}
              type="range"
              min={0}
              max={359}
              value={hue ?? DEFAULT_HUE}
              disabled={!current.custom}
              aria-describedby={current.custom ? undefined : `${id}-custom-locked`}
              onChange={(event) => {
                setPalette(null);
                setHue(Number(event.target.value));
              }}
            />
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="type-label">{t('fontHeading')}</legend>
          <div className="flex flex-wrap gap-2">
            {INVITATION_FONTS.map((value) => (
              <label
                key={value}
                className={`cursor-pointer rounded-md border px-3 py-2 ${font === value ? 'border-brand' : 'border-border'}`}
                style={{ fontFamily: INVITATION_FONT_VARIABLES[value] }}
              >
                <input
                  type="radio"
                  name={`${id}-font`}
                  className="sr-only"
                  checked={font === value}
                  onChange={() => setFont(value)}
                />
                {t(`font.${value}`)}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="type-label">{t('effectHeading')}</legend>
          <p className="text-xs text-foreground-muted">{t('effectHint')}</p>
          <div className="flex flex-wrap gap-2">
            {INVITATION_EFFECTS.map((value) => (
              <label
                key={value}
                className={`cursor-pointer rounded-md border px-3 py-2 text-sm ${effect === value ? 'border-brand' : 'border-border'}`}
              >
                <input
                  type="radio"
                  name={`${id}-effect`}
                  className="sr-only"
                  checked={effect === value}
                  onChange={() => setEffect(value)}
                />
                {t(`effect.${value}`)}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="type-label">{t('posterHeading')}</legend>
          <p className="text-xs text-foreground-muted">{t('posterHint')}</p>
          <label className="text-sm" htmlFor={`${id}-poster`}>
            {t('posterLabel')}
          </label>
          <input
            id={`${id}-poster`}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            disabled={!current.custom || uploading === 'uploading'}
            aria-describedby={current.custom ? undefined : `${id}-custom-locked`}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file !== undefined) void uploadPoster(file);
            }}
          />
          {uploading === 'uploading' ? <p className="text-xs">{t('uploading')}</p> : null}
          {uploading === 'failed' ? (
            <p className="text-xs text-danger" role="alert">
              {t('uploadFailed')}
            </p>
          ) : null}
          {posterMediaId === null ? null : (
            <Button type="button" size="sm" variant="ghost" onClick={removePoster}>
              {t('posterRemove')}
            </Button>
          )}
        </fieldset>

        {current.custom ? null : (
          <p id={`${id}-custom-locked`} className="text-xs text-foreground-muted">
            {t('customLocked')}
          </p>
        )}

        <FormError result={result} />
        <div>
          <Button type="submit" loading={saving}>
            {t('save')}
          </Button>
          {result?.ok === true ? (
            <output className="ms-3 text-sm" aria-live="polite">
              {t('saved')}
            </output>
          ) : null}
        </div>
      </form>
    </div>
  );
}
