'use client';

/**
 * Make or edit a greeting card (TASK-176 · `EVT-17`; PRD §12 q1285): the
 * Invitation Style pieces — an artwork or none, a colour or a custom hue, a
 * font, an effect — and the message with optional names, drawn live in the
 * preview with the text colour the API will compute (`resolveColours`).
 *
 * Swatches, artworks, fonts and effects are real radio groups, so a keyboard
 * moves through them. The form dispatches from `onSubmit` (`useKeptForm`): a
 * refusal keeps what was written.
 */

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  INVITATION_ART,
  INVITATION_EFFECTS,
  INVITATION_FONTS,
  INVITATION_PALETTE_COLOURS,
  INVITATION_PALETTES,
  resolveColours,
  type GreetingCard,
  type InvitationArt,
  type InvitationEffect,
  type InvitationFont,
  type InvitationPaletteId,
} from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import { saveGreetingCard } from '@/actions/greeting-card.actions';
import { GreetingCardView } from '@/components/cards/greeting-card-view';
import { InvitationArtwork } from '@/components/events/style/invitation-art';
import { CsrfField, errorFor, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

const RADIO = 'peer sr-only';
const CHOICE =
  'cursor-pointer rounded-md border border-border px-3 py-2 text-sm peer-checked:border-brand peer-checked:ring-2 peer-checked:ring-brand peer-focus-visible:ring-2 peer-focus-visible:ring-ring';

export function GreetingCardForm({
  csrf,
  card,
  messageMax,
}: {
  readonly csrf: string;
  readonly card: GreetingCard | null;
  readonly messageMax: number;
}): React.JSX.Element {
  const t = useTranslations('cards');
  const style = useTranslations('events.style');
  const id = useId();
  const { result, pending, formProps } = useKeptForm(saveGreetingCard);

  const [art, setArt] = useState<InvitationArt | 'none'>(card?.art ?? 'balloons');
  const [colourKind, setColourKind] = useState<'palette' | 'hue'>(
    card?.customHue === null || card === null ? 'palette' : 'hue',
  );
  const [palette, setPalette] = useState<InvitationPaletteId>(card?.palette ?? 'sunset');
  const [hue, setHue] = useState(card?.customHue ?? 200);
  const [font, setFont] = useState<InvitationFont>(card?.font ?? 'friendly');
  const [effect, setEffect] = useState<InvitationEffect>(card?.effect ?? 'confetti');
  const [message, setMessage] = useState(card?.message ?? '');
  const [toName, setToName] = useState(card?.toName ?? '');
  const [fromName, setFromName] = useState(card?.fromName ?? '');

  const colours = resolveColours(
    colourKind === 'hue' ? { palette: null, customHue: hue } : { palette, customHue: null },
  );

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form {...formProps} className="flex flex-col gap-5" aria-label={t('formLabel')}>
        <CsrfField token={csrf} />
        {card === null ? null : <input type="hidden" name="id" value={card.id} />}

        <fieldset className="flex flex-col gap-2">
          <legend className="type-label">{t('artHeading')}</legend>
          <div className="flex flex-wrap gap-2">
            {(['none', ...INVITATION_ART] as const).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="art"
                  value={value}
                  className={RADIO}
                  checked={art === value}
                  onChange={() => setArt(value)}
                />
                <span className={`${CHOICE} flex items-center gap-2`}>
                  {value === 'none' ? null : <InvitationArtwork art={value} className="size-6" />}
                  {t(`art.${value}`)}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="type-label">{style('colourHeading')}</legend>
          <input type="hidden" name="colourKind" value={colourKind} />
          <div className="flex flex-wrap gap-2">
            {INVITATION_PALETTES.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="palette"
                  value={value}
                  className={RADIO}
                  checked={colourKind === 'palette' && palette === value}
                  onChange={() => {
                    setColourKind('palette');
                    setPalette(value);
                  }}
                />
                <span className={`${CHOICE} flex items-center gap-2`}>
                  <span
                    aria-hidden="true"
                    className="size-4 rounded-full border border-border"
                    style={{ backgroundColor: INVITATION_PALETTE_COLOURS[value].background }}
                  />
                  {style(`palette.${value}`)}
                </span>
              </label>
            ))}
          </div>
          <label htmlFor={`${id}-hue`} className="flex items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={colourKind === 'hue'}
              onChange={(change) => setColourKind(change.target.checked ? 'hue' : 'palette')}
              aria-label={style('customHueLabel')}
            />
            {style('customHueLabel')}
          </label>
          {colourKind === 'hue' ? (
            <input
              id={`${id}-hue`}
              type="range"
              name="customHue"
              min={0}
              max={359}
              value={hue}
              onChange={(change) => setHue(Number(change.target.value))}
              aria-label={style('customHueLabel')}
            />
          ) : null}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="type-label">{style('fontHeading')}</legend>
          <div className="flex flex-wrap gap-2">
            {INVITATION_FONTS.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="font"
                  value={value}
                  className={RADIO}
                  checked={font === value}
                  onChange={() => setFont(value)}
                />
                <span className={CHOICE}>{style(`font.${value}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="type-label">{style('effectHeading')}</legend>
          <p className="text-xs text-foreground-muted">{style('effectHint')}</p>
          <div className="flex flex-wrap gap-2">
            {INVITATION_EFFECTS.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="effect"
                  value={value}
                  className={RADIO}
                  checked={effect === value}
                  onChange={() => setEffect(value)}
                />
                <span className={CHOICE}>{style(`effect.${value}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <Input
          name="toName"
          label={t('toLabel')}
          maxLength={80}
          value={toName}
          onChange={(change) => setToName(change.target.value)}
          error={errorFor(result, 'toName')}
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-message`} className="text-sm font-medium">
            {t('messageLabel')}
          </label>
          <textarea
            id={`${id}-message`}
            name="message"
            required
            rows={5}
            maxLength={messageMax}
            value={message}
            onChange={(change) => setMessage(change.target.value)}
            aria-describedby={`${id}-message-hint`}
            aria-invalid={errorFor(result, 'message') === undefined ? undefined : true}
            className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <p id={`${id}-message-hint`} className="text-xs text-foreground-muted">
            {errorFor(result, 'message') ??
              t('messageHint', { used: message.length, max: messageMax })}
          </p>
        </div>
        <Input
          name="fromName"
          label={t('fromLabel')}
          maxLength={80}
          value={fromName}
          onChange={(change) => setFromName(change.target.value)}
          error={errorFor(result, 'fromName')}
        />

        <FormError result={result} />
        <div className="flex items-center gap-3">
          <Button type="submit" loading={pending}>
            {card === null ? t('create') : t('save')}
          </Button>
          {result?.ok === true ? (
            <output className="text-sm" aria-live="polite">
              {t('saved')}
            </output>
          ) : null}
        </div>
      </form>

      <section aria-label={t('previewLabel')} className="flex flex-col gap-2">
        <h2 className="type-label">{t('previewLabel')}</h2>
        <GreetingCardView
          card={{
            art: art === 'none' ? null : art,
            ...colours,
            font,
            effect,
            message: message.trim() === '' ? t('messagePlaceholder') : message,
            toName: toName.trim() === '' ? null : toName,
            fromName: fromName.trim() === '' ? null : fromName,
          }}
          labels={{
            to: (name) => t('to', { name }),
            from: (name) => t('from', { name }),
          }}
        />
      </section>
    </div>
  );
}
