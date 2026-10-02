'use client';

/**
 * Build or change an audience (P101l · `ADS-3` over P101g): a name and at
 * most one rule of each kind, all of which must match — people who saw or
 * clicked the organization's ads within a few days, followers of its
 * locations, and reviewers, diners or service customers of them within a
 * number of days. A box per kind in the contracts' order; the write is posted
 * as one JSON field and every refusal lands beside its kind
 * (`audienceErrorKeyOf`). Nobody's membership exists to count, so the builder
 * never says how many people match.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import { AD_AUDIENCE_NAME_MAX, AD_AUDIENCE_RULE_KINDS, type AdAudience } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveAudienceAction } from '@/actions/organization-ads.actions';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import {
  AD_AUDIENCE_DAYS_MAX,
  AD_RETARGETING_DAYS_MAX,
  AD_RETARGETING_EVENTS,
  AUDIENCE_FIELD,
  EMPTY_RULE,
  audienceDraftOf,
  audienceErrorKeyOf,
  audienceWriteOf,
  emptyAudienceDraft,
  type AudienceDraft,
  type RuleDraft,
} from '@/lib/organization-audiences';

export function AudienceBuilder({
  organizationId,
  locations,
  audience,
  csrfField,
}: {
  readonly organizationId: string;
  readonly locations: readonly { readonly id: string; readonly label: string }[];
  readonly audience?: AdAudience;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.ads.audiences');
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    saveAudienceAction,
    IDLE,
  );
  const [draft, setDraft] = useState<AudienceDraft>(() =>
    audience === undefined ? emptyAudienceDraft() : audienceDraftOf(audience),
  );
  const write = audienceWriteOf(draft);
  const errors: Record<string, string[]> = {};
  if (state?.ok === false) {
    for (const error of state.fieldErrors) {
      const key = audienceErrorKeyOf(error.path, write);
      (errors[key] ??= []).push(error.message);
    }
  }
  const setRule = (kind: (typeof AD_AUDIENCE_RULE_KINDS)[number], rule: RuleDraft | null): void =>
    setDraft({ ...draft, rules: { ...draft.rules, [kind]: rule } });

  return (
    <form
      onSubmit={submitWithoutReset(action)}
      className="flex flex-col gap-5"
      aria-label={audience === undefined ? t('newLabel') : t('editLabel')}
      data-testid="audience-builder"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="organizationId" value={organizationId} />
      {audience === undefined ? null : (
        <input type="hidden" name="audienceId" value={audience.id} />
      )}
      <input type="hidden" name={AUDIENCE_FIELD} value={JSON.stringify(write)} />

      <Input
        label={t('name')}
        maxLength={AD_AUDIENCE_NAME_MAX}
        value={draft.name}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        error={(errors['name'] ?? [])[0]}
        required
        data-testid="audience-name"
      />

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">{t('rules')}</legend>
        <p className="text-xs text-foreground-muted">{t('rulesHint')}</p>
        {AD_AUDIENCE_RULE_KINDS.map((kind) => {
          const rule = draft.rules[kind];
          const max = kind === 'retargeting' ? AD_RETARGETING_DAYS_MAX : AD_AUDIENCE_DAYS_MAX;
          return (
            <div
              key={kind}
              className="flex flex-col gap-2 rounded-md bg-surface-muted p-3"
              data-testid={`audience-rule-${kind}`}
            >
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={rule !== null}
                  onChange={(event) => setRule(kind, event.target.checked ? EMPTY_RULE : null)}
                  data-testid={`audience-rule-${kind}-on`}
                />
                <span>{t(`kinds.${kind}`)}</span>
              </label>
              {rule === null ? null : (
                <>
                  {kind === 'retargeting' ? (
                    <div
                      className="flex flex-wrap gap-4 text-sm"
                      role="radiogroup"
                      aria-label={t('event')}
                    >
                      {AD_RETARGETING_EVENTS.map((event) => (
                        <label key={event} className="flex items-center gap-2">
                          <input
                            type="radio"
                            name={`audience-event-${organizationId}`}
                            checked={rule.event === event}
                            onChange={() => setRule(kind, { ...rule, event })}
                          />
                          <span>{t(`events.${event}`)}</span>
                        </label>
                      ))}
                    </div>
                  ) : null}
                  {kind === 'followers' ? null : (
                    <Input
                      type="number"
                      min={1}
                      max={max}
                      label={t('withinDays', { max })}
                      value={rule.withinDays}
                      onChange={(event) =>
                        setRule(kind, { ...rule, withinDays: event.target.value })
                      }
                      data-testid={`audience-rule-${kind}-days`}
                    />
                  )}
                  {kind === 'retargeting' || locations.length === 0 ? null : (
                    <fieldset className="flex flex-col gap-1 text-sm">
                      <legend className="mb-1">{t('locations')}</legend>
                      <p className="text-xs text-foreground-muted">{t('locationsHint')}</p>
                      {locations.map((location) => (
                        <label key={location.id} className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={rule.locationIds.includes(location.id)}
                            onChange={(event) =>
                              setRule(kind, {
                                ...rule,
                                locationIds: event.target.checked
                                  ? [...rule.locationIds, location.id]
                                  : rule.locationIds.filter((id) => id !== location.id),
                              })
                            }
                          />
                          <span>{location.label}</span>
                        </label>
                      ))}
                    </fieldset>
                  )}
                  {(errors[`rules.${kind}`] ?? []).length === 0 ? null : (
                    <ul role="alert" className="list-disc pl-5 text-sm text-danger">
                      {(errors[`rules.${kind}`] ?? []).map((message) => (
                        <li key={message}>{message}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          );
        })}
        {(errors['rules'] ?? []).length === 0 ? null : (
          <p role="alert" className="text-sm text-danger">
            {(errors['rules'] ?? []).join(' ')}
          </p>
        )}
      </fieldset>

      {state?.ok === false ? (
        <p
          role="alert"
          className="text-sm text-danger"
          data-testid="audience-refusal"
          data-code={state.code}
        >
          {state.message}
        </p>
      ) : null}
      <div>
        <Button type="submit" loading={pending} data-testid="audience-save">
          {audience === undefined ? t('create') : t('save')}
        </Button>
      </div>
    </form>
  );
}
