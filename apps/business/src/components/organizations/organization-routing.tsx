'use client';

/**
 * The lead-routing builder (P101h · `ADS-3` over P101b; feature map §27 row 1
 * "lead routing"): an ordered list of rules — the first whose every condition
 * matches, and whose people can take the lead, decides — and the required
 * fallback.
 *
 * Each rule is drawn **by kind** (a box per condition kind in the contracts'
 * order) and the whole set is posted as one JSON field the action parses with
 * `LeadRoutingInputSchema`; `lib/organization-routing.ts` turns a refusal's
 * positional path back into the box that holds it. A saved id the lists no
 * longer offer stays ticked (labelled as such) so a resave never drops it
 * silently — the save refuses it at its path instead.
 *
 * The form dispatches without React's post-action reset (P100k), so the boxes
 * still drawn after a refusal are the ones posted; after a save the drafts are
 * re-seeded from the answer, once per answer, rather than remounting the form
 * (P100j — a remount would drop the "saved" sentence).
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import {
  LEAD_ROUTING_ACTION_KINDS,
  LEAD_ROUTING_CONDITION_KINDS,
  LEAD_ROUTING_MAX_KM,
  LEAD_ROUTING_NAME_MAX,
  type LeadRouting,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveLeadRoutingAction } from '@/actions/organization.actions';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import {
  EMPTY_CONDITIONS,
  LOCATION_TEAM,
  ROUTING_FIELD,
  draftOf,
  routingErrorsByKey,
  routingInputOf,
  routingShapeProblems,
  type ActionDraft,
  type ActionKind,
  type ConditionKind,
  type ConditionsDraft,
  type RoutingDraft,
  type RuleDraft,
} from '@/lib/organization-routing';

export interface RoutingChoice {
  readonly id: string;
  readonly label: string;
}

export interface RoutingChoices {
  readonly locations: readonly RoutingChoice[];
  readonly groups: readonly RoutingChoice[];
  readonly categories: readonly RoutingChoice[];
  /** Accounts that may be named — they handle leads at the organization or a group. */
  readonly handlers: readonly RoutingChoice[];
}

const SELECT = 'rounded-md border border-border bg-surface px-3 py-2 text-sm';

function toggled(list: readonly string[], id: string, on: boolean): string[] {
  return on ? [...list.filter((entry) => entry !== id), id] : list.filter((entry) => entry !== id);
}

/** The choices plus every saved id they no longer offer, so it stays ticked and visible. */
function withUnlisted(
  choices: readonly RoutingChoice[],
  picked: readonly string[],
  unlisted: string,
): RoutingChoice[] {
  const known = new Set(choices.map((choice) => choice.id));
  return [
    ...choices,
    ...picked.filter((id) => !known.has(id)).map((id) => ({ id, label: `${unlisted} (${id})` })),
  ];
}

let nextKey = 0;
function freshKey(): string {
  nextKey += 1;
  return `new-${String(nextKey)}`;
}

export function LeadRoutingBuilder({
  organizationId,
  saved,
  choices,
  csrfField,
}: {
  readonly organizationId: string;
  readonly saved: LeadRouting;
  readonly choices: RoutingChoices;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.routing');
  const [result, action, pending] = useActionState<ActionResult<LeadRouting> | undefined, FormData>(
    saveLeadRoutingAction,
    IDLE,
  );
  const [draft, setDraft] = useState<RoutingDraft>(() => draftOf(saved));
  const [seededFrom, setSeededFrom] = useState<ActionResult<LeadRouting> | undefined>(IDLE);

  // A save answers the set as stored: re-seed from it once per answer.
  if (result !== seededFrom) {
    setSeededFrom(result);
    if (result?.ok === true) setDraft(draftOf(result.data));
  }

  const input = routingInputOf(draft);
  const shape = routingShapeProblems(input);
  const sentProblems =
    result?.ok === false
      ? result.fieldErrors.map((error) => ({ path: error.path, message: error.message }))
      : [];
  const errors = routingErrorsByKey(result?.ok === false ? sentProblems : [], input);
  const listErrors = errors['rules'] ?? [];

  const setRule = (index: number, rule: RuleDraft): void =>
    setDraft({ ...draft, rules: draft.rules.map((entry, at) => (at === index ? rule : entry)) });
  const move = (index: number, by: -1 | 1): void => {
    const rules = [...draft.rules];
    const [rule] = rules.splice(index, 1);
    if (rule === undefined) return;
    rules.splice(index + by, 0, rule);
    setDraft({ ...draft, rules });
  };

  return (
    <form
      onSubmit={submitWithoutReset(action)}
      className="flex flex-col gap-6"
      aria-label={t('formLabel')}
      data-testid="routing-builder"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name={ROUTING_FIELD} value={JSON.stringify(input)} />

      <ol className="flex flex-col gap-4">
        {draft.rules.map((rule, index) => (
          <li key={rule.key}>
            <RuleFieldset
              index={index}
              count={draft.rules.length}
              rule={rule}
              choices={choices}
              errors={errors}
              onChange={(next) => setRule(index, next)}
              onMove={(by) => move(index, by)}
              onRemove={() =>
                setDraft({ ...draft, rules: draft.rules.filter((_, at) => at !== index) })
              }
            />
          </li>
        ))}
      </ol>
      {draft.rules.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('noRules')}</p>
      ) : null}
      <ProblemList messages={listErrors} />
      <div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() =>
            setDraft({
              ...draft,
              rules: [
                ...draft.rules,
                {
                  key: freshKey(),
                  name: '',
                  conditions: { ...EMPTY_CONDITIONS, location: [] },
                  extra: [],
                  action: LOCATION_TEAM,
                },
              ],
            })
          }
          data-testid="routing-add-rule"
        >
          {t('addRule')}
        </Button>
      </div>

      <fieldset
        className="flex flex-col gap-3 rounded-md border border-border p-4"
        data-testid="routing-fallback"
      >
        <legend className="px-1 text-sm font-medium">{t('fallback')}</legend>
        <p className="text-xs text-foreground-muted">{t('fallbackHint')}</p>
        <ActionBoxes
          name="fallback"
          value={draft.fallback}
          handlers={choices.handlers}
          onChange={(fallback) => setDraft({ ...draft, fallback })}
        />
        <ProblemList messages={errors['fallback'] ?? []} />
      </fieldset>

      {shape.length === 0 ? null : (
        <p className="text-sm text-foreground-muted" data-testid="routing-incomplete">
          {t('incomplete')}
        </p>
      )}
      {result?.ok === false ? (
        <p
          role="alert"
          className="text-sm text-danger"
          data-testid="routing-refusal"
          data-code={result.code}
        >
          {result.message}
        </p>
      ) : null}
      {result?.ok === true ? (
        <output className="block text-sm text-success" data-testid="routing-saved">
          {t('saved')}
        </output>
      ) : null}
      <div>
        <Button type="submit" loading={pending} data-testid="routing-save">
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

function ProblemList({
  messages,
}: {
  readonly messages: readonly string[];
}): React.JSX.Element | null {
  if (messages.length === 0) return null;
  return (
    <ul role="alert" className="list-disc pl-5 text-sm text-danger">
      {messages.map((message) => (
        <li key={message}>{message}</li>
      ))}
    </ul>
  );
}

function RuleFieldset({
  index,
  count,
  rule,
  choices,
  errors,
  onChange,
  onMove,
  onRemove,
}: {
  readonly index: number;
  readonly count: number;
  readonly rule: RuleDraft;
  readonly choices: RoutingChoices;
  readonly errors: Readonly<Record<string, readonly string[]>>;
  readonly onChange: (rule: RuleDraft) => void;
  readonly onMove: (by: -1 | 1) => void;
  readonly onRemove: () => void;
}): React.JSX.Element {
  const t = useTranslations('organizations.routing');
  const at = `rules.${String(index)}`;
  const position = index + 1;
  const setConditions = (conditions: ConditionsDraft): void => onChange({ ...rule, conditions });

  return (
    <fieldset
      className="flex flex-col gap-4 rounded-md border border-border p-4"
      data-testid={`routing-rule-${String(position)}`}
    >
      <legend className="px-1 text-sm font-medium">{t('ruleLegend', { position })}</legend>
      <Input
        name={`${at}.name`}
        label={t('ruleName')}
        maxLength={LEAD_ROUTING_NAME_MAX}
        required
        value={rule.name}
        onChange={(event) => onChange({ ...rule, name: event.target.value })}
        error={(errors[`${at}.name`] ?? [])[0]}
        data-testid={`routing-rule-${String(position)}-name`}
      />

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">{t('when')}</legend>
        <p className="text-xs text-foreground-muted">{t('whenHint')}</p>
        {LEAD_ROUTING_CONDITION_KINDS.map((kind) => (
          <ConditionBox
            key={kind}
            kind={kind}
            position={position}
            conditions={rule.conditions}
            choices={choices}
            onChange={setConditions}
            errors={errors[`${at}.${kind}`] ?? []}
          />
        ))}
        {rule.extra.length === 0 ? null : (
          <p className="text-xs text-foreground-muted" data-testid="routing-extra">
            {t('extra', { count: rule.extra.length })}
          </p>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('then')}</legend>
        <ActionBoxes
          name={`${at}.action`}
          value={rule.action}
          handlers={choices.handlers}
          onChange={(action) => onChange({ ...rule, action })}
        />
        <ProblemList messages={errors[`${at}.action`] ?? []} />
      </fieldset>
      <ProblemList messages={errors[at] ?? []} />

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={index === 0}
          onClick={() => onMove(-1)}
        >
          {t('moveUp', { position })}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={index === count - 1}
          onClick={() => onMove(1)}
        >
          {t('moveDown', { position })}
        </Button>
        <Button type="button" size="sm" variant="danger" onClick={onRemove}>
          {t('remove', { position })}
        </Button>
      </div>
    </fieldset>
  );
}

function ConditionBox({
  kind,
  position,
  conditions,
  choices,
  onChange,
  errors,
}: {
  readonly kind: ConditionKind;
  readonly position: number;
  readonly conditions: ConditionsDraft;
  readonly choices: RoutingChoices;
  readonly onChange: (conditions: ConditionsDraft) => void;
  readonly errors: readonly string[];
}): React.JSX.Element {
  const t = useTranslations('organizations.routing');
  const ids = useId();
  const asked = conditions[kind] !== null;
  const testId = `routing-rule-${String(position)}-${kind}`;

  const turn = (on: boolean): void => {
    if (kind === 'distance') onChange({ ...conditions, distance: on ? '' : null });
    else onChange({ ...conditions, [kind]: on ? [] : null });
  };

  let body: React.ReactNode = null;
  if (asked) {
    if (kind === 'distance') {
      body = (
        <Input
          type="number"
          inputMode="decimal"
          min={1}
          max={LEAD_ROUTING_MAX_KM}
          label={t('maxKm', { max: LEAD_ROUTING_MAX_KM })}
          value={conditions.distance ?? ''}
          onChange={(event) => onChange({ ...conditions, distance: event.target.value })}
          data-testid={`${testId}-km`}
        />
      );
    } else if (kind === 'category') {
      const picked = conditions.category ?? [];
      const listed = withUnlisted(choices.categories, picked, t('unlisted'));
      body = (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-categories`} className="text-sm">
            {t('categories')}
          </label>
          <select
            id={`${ids}-categories`}
            multiple
            size={Math.min(8, Math.max(3, listed.length))}
            value={[...picked]}
            onChange={(event) =>
              onChange({
                ...conditions,
                category: [...event.target.selectedOptions].map((option) => option.value),
              })
            }
            className={SELECT}
            data-testid={`${testId}-select`}
          >
            {listed.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
        </div>
      );
    } else {
      const picked = (kind === 'location' ? conditions.location : conditions.location_group) ?? [];
      const listed = withUnlisted(
        kind === 'location' ? choices.locations : choices.groups,
        picked,
        t('unlisted'),
      );
      body =
        listed.length === 0 ? (
          <p className="text-sm text-foreground-muted">
            {kind === 'location' ? t('noLocations') : t('noGroups')}
          </p>
        ) : (
          <div className="flex flex-col gap-1" data-testid={`${testId}-choices`}>
            {listed.map((choice) => (
              <label key={choice.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={picked.includes(choice.id)}
                  onChange={(event) =>
                    onChange({
                      ...conditions,
                      [kind]: toggled(picked, choice.id, event.target.checked),
                    })
                  }
                />
                <span>{choice.label}</span>
              </label>
            ))}
          </div>
        );
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-md bg-surface-muted p-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={asked}
          onChange={(event) => turn(event.target.checked)}
          data-testid={testId}
        />
        <span>{t(`conditions.${kind}`)}</span>
      </label>
      {body}
      <ProblemList messages={errors} />
    </div>
  );
}

function ActionBoxes({
  name,
  value,
  handlers,
  onChange,
}: {
  /** Names the radio group; never read by the action (the JSON field is). */
  readonly name: string;
  readonly value: ActionDraft;
  readonly handlers: readonly RoutingChoice[];
  readonly onChange: (value: ActionDraft) => void;
}): React.JSX.Element {
  const t = useTranslations('organizations.routing');
  const ids = useId();
  const testId = `routing-${name.replaceAll('.', '-')}`;
  const pick = (kind: ActionKind): void => {
    if (kind === 'location_team') onChange(LOCATION_TEAM);
    else onChange({ ...value, kind });
  };
  const members = withUnlisted(
    handlers,
    value.kind === 'member' && value.userId !== '' ? [value.userId] : [],
    t('unlisted'),
  );
  const rotation = withUnlisted(
    handlers,
    value.kind === 'round_robin' ? value.userIds : [],
    t('unlisted'),
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1" role="radiogroup" aria-label={t('actionLabel')}>
        {LEAD_ROUTING_ACTION_KINDS.map((kind) => (
          <label key={kind} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={`${ids}-${name}`}
              value={kind}
              checked={value.kind === kind}
              onChange={() => pick(kind)}
              data-testid={`${testId}-kind-${kind}`}
            />
            <span>{t(`actions.${kind}`)}</span>
          </label>
        ))}
      </div>
      {value.kind === 'member' ? (
        handlers.length === 0 && value.userId === '' ? (
          <p className="text-sm text-foreground-muted">{t('noHandlers')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-member`} className="text-sm">
              {t('member')}
            </label>
            <select
              id={`${ids}-member`}
              value={value.userId}
              onChange={(event) => onChange({ ...value, userId: event.target.value })}
              className={`${SELECT} font-mono`}
              data-testid={`${testId}-member`}
            >
              <option value="">{t('chooseMember')}</option>
              {members.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
          </div>
        )
      ) : null}
      {value.kind === 'round_robin' ? (
        <fieldset className="flex flex-col gap-1" data-testid={`${testId}-rotation`}>
          <legend className="mb-1 text-sm">{t('rotation')}</legend>
          {rotation.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('noHandlers')}</p>
          ) : (
            rotation.map((choice) => (
              <label key={choice.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={value.userIds.includes(choice.id)}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      userIds: toggled(value.userIds, choice.id, event.target.checked),
                    })
                  }
                />
                <span className="font-mono text-xs">{choice.label}</span>
              </label>
            ))
          )}
          <p className="text-xs text-foreground-muted">{t('rotationHint')}</p>
        </fieldset>
      ) : null}
    </div>
  );
}
