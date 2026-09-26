'use client';

/**
 * The email and push campaign composer (P90e · TASK-090e; ADR-117).
 *
 * Compose → preview → send. The preview shows the message as each chosen
 * channel carries it and the place's **count** of consenting accounts, read
 * again at that moment; Send is only offered from the preview, and not at all
 * while the count is 0 (P88d: a sentence instead of an offered 422).
 *
 * ## A refusal keeps what was typed
 *
 * Every field is React state and the form dispatches from `onSubmit` in a
 * transition (P88e): a 429 for the place's window or a 403 for the switch is an
 * expected answer, and React resets a `<form action>` once its action settles.
 *
 * ## One key per message
 *
 * The Idempotency-Key is minted here and kept while the fingerprint — the
 * words, the channels and the place — is unchanged (`campaignFingerprint`), so a
 * press after a timeout resends the same campaign rather than a second one.
 */

import { startTransition, useActionState, useRef, useState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import {
  MarketingCampaignRequestSchema,
  fieldErrorsFromZod,
  type FieldError,
  type MarketingCampaignChannel,
  type MarketingCampaignRules,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { previewCampaignAudienceAction, sendCampaignAction } from '@/actions/campaigns.actions';
import { FormMessage } from '@/components/form-message';
import {
  CAMPAIGN_FIELDS as F,
  CHANNEL_LABELS,
  audienceOfChoice,
  campaignFingerprint,
  cityChoice,
  controlOfPath,
  countryChoice,
  placeLabel,
} from '@/lib/campaigns';
import { CSRF_FIELD } from '@/lib/csrf-field';

export interface PlaceChoice {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
  readonly slug: string;
}

function newKey(): string {
  return `campaign:${crypto.randomUUID()}`;
}

export function CampaignComposer({
  csrf,
  rules,
  countries,
  cities,
}: {
  readonly csrf: string;
  readonly rules: MarketingCampaignRules;
  readonly countries: readonly PlaceChoice[];
  /** The city search's results, when one was run. */
  readonly cities: readonly PlaceChoice[];
}): React.JSX.Element {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [channels, setChannels] = useState<readonly MarketingCampaignChannel[]>(rules.channels);
  // Never preselected: choosing is what asks for the count.
  const [place, setPlace] = useState('');
  const [stage, setStage] = useState<'compose' | 'preview'>('compose');
  const [localErrors, setLocalErrors] = useState<readonly FieldError[]>([]);

  const [count, askCount, counting] = useActionState(previewCampaignAudienceAction, undefined);
  const [sent, send, sending] = useActionState<ActionResult<never> | undefined, FormData>(
    sendCampaignAction,
    undefined,
  );

  const key = useRef<{ fingerprint: string; value: string } | null>(null);
  const keyFor = (fingerprint: string): string => {
    if (key.current?.fingerprint !== fingerprint) key.current = { fingerprint, value: newKey() };
    return key.current.value;
  };

  const recount = (choice: string): void => {
    if (audienceOfChoice(choice) === undefined) return;
    const data = new FormData();
    data.set(CSRF_FIELD, csrf);
    data.set(F.place, choice);
    startTransition(() => {
      askCount(data);
    });
  };

  const errorOf = (control: string): string | undefined =>
    [...localErrors, ...(sent !== undefined && !sent.ok ? sent.fieldErrors : [])].find(
      (error) => controlOfPath(error.path) === control,
    )?.message;

  const preview = (): void => {
    const parsed = MarketingCampaignRequestSchema.safeParse({
      title,
      body,
      channels,
      audience: audienceOfChoice(place),
    });
    if (!parsed.success) {
      setLocalErrors(fieldErrorsFromZod(parsed.error));
      return;
    }
    setLocalErrors([]);
    setStage('preview');
    recount(place);
  };

  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    // Minted at the press, kept while the message is the same (see the header).
    data.set(F.idempotencyKey, keyFor(campaignFingerprint({ title, body, channels, place })));
    startTransition(() => {
      send(data);
    });
  };

  // The count shown is the one for the place chosen now: an answer for the
  // place chosen before (a city, then its country) is never drawn against it.
  const counted = count?.ok === true ? count.data : undefined;
  const countIsFor =
    counted !== undefined &&
    place ===
      (counted.place.kind === 'country'
        ? countryChoice(counted.place.country ?? '')
        : cityChoice(counted.place.locationId));
  const consenting = countIsFor ? counted.consenting : undefined;

  const placeOptions = [
    { value: '', label: 'Choose a country or a city…' },
    ...cities.map((city) => ({
      value: cityChoice(city.id),
      label: `City — ${city.name} (${city.slug})`,
    })),
    ...countries.flatMap((country) =>
      country.code === null
        ? []
        : [
            {
              value: countryChoice(country.code),
              label: `Country — ${country.name} (${country.code})`,
            },
          ],
    ),
  ];

  return (
    <form onSubmit={onSubmit} className="space-y-4" data-testid="campaign-composer">
      <input type="hidden" name={CSRF_FIELD} value={csrf} />

      {stage === 'compose' ? (
        <div className="space-y-4">
          <Select
            name={F.place}
            label="Who receives it"
            value={place}
            options={placeOptions}
            onChange={(value) => {
              setPlace(value);
              recount(value);
            }}
            hint="Every account whose home is in this country or city and that has opted in to marketing. Search for a city above to add it to the list."
          />
          {errorOf(F.place) === undefined ? null : (
            <p role="alert" className="text-sm text-danger">
              {errorOf(F.place)}
            </p>
          )}
          <AudienceCount
            consenting={consenting}
            placeName={countIsFor ? placeLabel(counted.place) : undefined}
            counting={counting}
            failure={count !== undefined && !count.ok ? count.message : undefined}
          />

          <Input
            name={F.title}
            label="Title"
            value={title}
            maxLength={rules.titleMax}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
            hint={`The email's subject and the push notification's title. At most ${String(rules.titleMax)} characters.`}
            error={errorOf(F.title)}
          />

          <div className="space-y-1 text-sm">
            <label htmlFor="campaign-body" className="block font-medium">
              Message
            </label>
            <textarea
              id="campaign-body"
              name={F.body}
              rows={8}
              value={body}
              maxLength={rules.bodyMax}
              onChange={(event) => {
                setBody(event.target.value);
              }}
              aria-describedby="campaign-body-hint"
              aria-invalid={errorOf(F.body) === undefined ? undefined : true}
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
            />
            <p id="campaign-body-hint" className="text-xs text-foreground-muted">
              Plain text, at most {rules.bodyMax} characters. It has no link: the inbox item carries
              the whole message (PRD §12 q742).
            </p>
            {errorOf(F.body) === undefined ? null : (
              <p role="alert" className="text-sm text-danger">
                {errorOf(F.body)}
              </p>
            )}
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Channels</legend>
            {rules.channels.map((channel) => (
              <label key={channel} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name={F.channels}
                  value={channel}
                  checked={channels.includes(channel)}
                  onChange={(event) => {
                    setChannels(
                      event.target.checked
                        ? rules.channels.filter((c) => c === channel || channels.includes(c))
                        : channels.filter((c) => c !== channel),
                    );
                  }}
                />
                {CHANNEL_LABELS[channel]}
              </label>
            ))}
            <p className="text-xs text-foreground-muted">
              No SMS: marketing is never sent by text. Email reaches only a verified address, and
              each account also has its own switch per channel.
            </p>
            {errorOf(F.channels) === undefined ? null : (
              <p role="alert" className="text-sm text-danger">
                {errorOf(F.channels)}
              </p>
            )}
          </fieldset>

          <Button type="button" onClick={preview}>
            Preview
          </Button>
        </div>
      ) : (
        <div className="space-y-4" data-testid="campaign-preview">
          {/* The fields travel as hidden inputs, so the form's own action sends the same thing. */}
          <input type="hidden" name={F.place} value={place} />
          <input type="hidden" name={F.title} value={title} />
          <input type="hidden" name={F.body} value={body} />
          {channels.map((channel) => (
            <input key={channel} type="hidden" name={F.channels} value={channel} />
          ))}

          <AudienceCount
            consenting={consenting}
            placeName={countIsFor ? placeLabel(counted.place) : undefined}
            counting={counting}
            failure={count !== undefined && !count.ok ? count.message : undefined}
          />

          <ul className="grid gap-3 sm:grid-cols-2">
            {channels.map((channel) => (
              <li key={channel} className="rounded-md border border-border p-3 text-sm">
                <p className="pb-1 text-xs font-medium uppercase text-foreground-muted">
                  {CHANNEL_LABELS[channel]}
                </p>
                <p className="font-semibold">{title}</p>
                <p className={channel === 'push' ? 'line-clamp-2' : 'whitespace-pre-wrap'}>
                  {body}
                </p>
              </li>
            ))}
          </ul>
          <p className="text-xs text-foreground-muted">
            Each email adds the platform&apos;s footer and an unsubscribe link, and following it
            withdraws the account&apos;s marketing consent.
          </p>

          {consenting === 0 ? (
            <p className="text-sm">
              Nobody in this place has opted in to marketing, so there is nobody to send it to.
            </p>
          ) : null}

          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setStage('compose');
              }}
            >
              Edit
            </Button>
            <Button
              type="submit"
              loading={sending}
              disabled={consenting === undefined || consenting === 0}
            >
              {consenting === undefined
                ? 'Send'
                : `Send to ${String(consenting)} account${consenting === 1 ? '' : 's'}`}
            </Button>
          </div>
          {sent !== undefined && !sent.ok && sent.fieldErrors.length > 0 ? (
            <ul className="text-sm text-danger">
              {sent.fieldErrors.map((error) => (
                <li key={`${error.path}:${error.message}`}>{error.message}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {/* Failures only: a send navigates to the campaign. */}
      <FormMessage state={sent} />
    </form>
  );
}

function AudienceCount({
  consenting,
  placeName,
  counting,
  failure,
}: {
  readonly consenting: number | undefined;
  readonly placeName: string | undefined;
  readonly counting: boolean;
  readonly failure: string | undefined;
}): React.JSX.Element | null {
  if (counting) {
    return <output className="block text-sm text-foreground-muted">Counting…</output>;
  }
  if (failure !== undefined) {
    return (
      <p role="alert" className="text-sm text-danger">
        {failure}
      </p>
    );
  }
  if (consenting === undefined || placeName === undefined) return null;
  return (
    <output className="block text-sm" data-testid="campaign-audience-count">
      {consenting} account{consenting === 1 ? '' : 's'} in {placeName}{' '}
      {consenting === 1 ? 'has' : 'have'} opted in to marketing. An account that has switched off
      every channel you chose is left out when it is sent.
    </output>
  );
}
