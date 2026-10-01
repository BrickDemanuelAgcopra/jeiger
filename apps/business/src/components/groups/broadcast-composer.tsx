'use client';

/**
 * The console's broadcast composer (`NOT-1`, `SOC-4`; P88d · TASK-088d; the
 * network's P100i; feature map §32 "all members … custom segments … network
 * broadcast").
 *
 * The web app's event composer, for the two subjects this console owns. A
 * group answers **every member** and **people picked**; a Pro Network answers
 * **every member of its groups, once each** — `custom` is absent for it,
 * because there is no network-wide directory to pick from (PRD §12 q939), and
 * the copy is the subject's own namespace (`broadcastMessages`). The member count is the API's
 * preview when the page rendered; a picked segment's count is the number
 * ticked, from the member directory. A **saved segment** (P100e's rule,
 * TASK-100k) is offered to both subjects when `broadcast_segments` is on for
 * the viewer: the picked segment's count is the API's
 * (`GET /broadcast-segments/:id/count`) once it is picked, and the send
 * freezes its rules (ADR-140 §3). The lengths are `GET /broadcasts/rules`,
 * never the contracts' wire ceilings (P83d). An audience of nobody is not
 * offered a Send button that would 422.
 *
 * The `Idempotency-Key` belongs to the message: minted when the organizer
 * presses Send, reused on a retry of the same message, and replaced when the
 * audience or the copy changes (P56).
 */

import { useActionState, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import { broadcastWait, broadcastWaitUnits, type BroadcastRules } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { sendGroupBroadcastAction, sendNetworkBroadcastAction } from '@/actions/broadcast.actions';
import { countSavedSegmentAction } from '@/actions/segment.actions';
import {
  BROADCAST_FIELDS,
  SUBJECT_ID_FIELD,
  broadcastMessages,
  type ConsoleBroadcastSubject,
} from '@/lib/broadcast-form';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';

export interface PickableMember {
  readonly userId: string;
  readonly displayName: string | null;
}

type Audience = 'members' | 'custom' | 'segment';

/** A saved segment the composer may address. */
export interface PickableSegment {
  readonly id: string;
  readonly name: string;
}

type SegmentCountState =
  | { readonly status: 'idle' | 'counting' | 'failed' }
  | { readonly status: 'counted'; readonly count: number };

function errorFor(result: ActionResult<never> | undefined, path: string): string | undefined {
  if (result === undefined || result.ok) return undefined;
  return result.fieldErrors.find((error) => error.path === path)?.message;
}

export interface CustomAudience {
  /** The directory for the picker; `null` when it could not be read. */
  readonly members: readonly PickableMember[] | null;
  /** The directory's own count, so a picker listing fewer can say so. */
  readonly directoryTotal: number;
}

const SEND = { group: sendGroupBroadcastAction, network: sendNetworkBroadcastAction } as const;

export function BroadcastComposer({
  subject,
  csrfField,
  rules,
  memberCount,
  custom,
  segments,
  segmentsHref,
}: {
  readonly subject: ConsoleBroadcastSubject;
  readonly csrfField: React.ReactNode;
  readonly rules: BroadcastRules;
  /** The API's count of `members`; `null` when it would not say. */
  readonly memberCount: number | null;
  /** People to pick from, where the subject answers a custom segment; absent where it does not. */
  readonly custom?: CustomAudience | undefined;
  /** The subject's saved segments, when `broadcast_segments` is on here; absent when it is off. */
  readonly segments?: readonly PickableSegment[] | undefined;
  /** Where segments are saved, for the "none yet" sentence. */
  readonly segmentsHref?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations(broadcastMessages(subject.type));
  const [audience, setAudience] = useState<Audience>('members');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [segmentId, setSegmentId] = useState('');
  const [segmentCount, setSegmentCount] = useState<SegmentCountState>({ status: 'idle' });
  const formRef = useRef<HTMLFormElement>(null);
  const counted = useRef(0);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const key = useRef<{ readonly fingerprint: string; readonly value: string } | null>(null);

  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    async (previous, form) => {
      const fingerprint = JSON.stringify([
        audience,
        [...picked].toSorted(),
        segmentId,
        title.trim(),
        body.trim(),
      ]);
      if (key.current?.fingerprint !== fingerprint) {
        key.current = { fingerprint, value: crypto.randomUUID() };
      }
      form.set(BROADCAST_FIELDS.idempotencyKey, key.current.value);
      return SEND[subject.type](previous, form);
    },
    IDLE,
  );

  useEffect(() => {
    if (audience !== 'segment' || segmentId === '') return;
    const form = formRef.current;
    if (form === null) return;
    const ticket = ++counted.current;
    setSegmentCount({ status: 'counting' });
    void (async () => {
      let next: SegmentCountState;
      try {
        const answer = await countSavedSegmentAction(new FormData(form));
        next = answer.ok ? { status: 'counted', count: answer.data.count } : { status: 'failed' };
      } catch {
        next = { status: 'failed' };
      }
      if (ticket === counted.current) setSegmentCount(next);
    })();
  }, [audience, segmentId]);

  const count =
    audience === 'custom'
      ? picked.size
      : audience === 'segment'
        ? segmentCount.status === 'counted'
          ? segmentCount.count
          : null
        : memberCount;
  const empty = count === 0 || (audience === 'segment' && segmentId === '');
  const bodyId = useId();
  const bodyError = errorFor(result, 'body');
  const pickError = errorFor(result, 'audience.userIds');
  const segmentError = errorFor(result, 'audience.segmentId');
  const segmentSelectId = useId();

  return (
    <form
      ref={formRef}
      onSubmit={submitWithoutReset(action)}
      className="flex flex-col gap-5"
      data-testid={`${subject.type}-broadcast-composer`}
    >
      {csrfField}
      <input type="hidden" name={SUBJECT_ID_FIELD[subject.type]} value={subject.id} />

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('audienceLegend')}</legend>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name={BROADCAST_FIELDS.audience}
            value="members"
            checked={audience === 'members'}
            onChange={() => setAudience('members')}
            data-testid="broadcast-audience-members"
          />
          <span>{t('everyMember')}</span>
          <span className="text-foreground-muted" data-testid="broadcast-count-members">
            {memberCount === null ? t('countUnknown') : t('people', { n: memberCount })}
          </span>
        </label>
        {custom === undefined ? null : (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={BROADCAST_FIELDS.audience}
              value="custom"
              checked={audience === 'custom'}
              onChange={() => setAudience('custom')}
              data-testid="broadcast-audience-custom"
            />
            <span>{t('picked')}</span>
            <span className="text-foreground-muted" data-testid="broadcast-count-custom">
              {t('pickedCount', { n: picked.size })}
            </span>
          </label>
        )}
        {segments === undefined ? null : (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={BROADCAST_FIELDS.audience}
              value="segment"
              checked={audience === 'segment'}
              onChange={() => setAudience('segment')}
              data-testid="broadcast-audience-segment"
            />
            <span>{t('savedSegment')}</span>
            {audience === 'segment' && segmentId !== '' ? (
              <span className="text-foreground-muted" data-testid="broadcast-count-segment">
                {segmentCount.status === 'counted'
                  ? t('people', { n: segmentCount.count })
                  : segmentCount.status === 'failed'
                    ? t('countUnknown')
                    : t('counting')}
              </span>
            ) : null}
          </label>
        )}
      </fieldset>

      {audience === 'segment' && segments !== undefined ? (
        segments.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="broadcast-no-segments">
            {t('noSegments')}{' '}
            {segmentsHref === undefined ? null : (
              <a href={segmentsHref} className="underline">
                {t('toSegments')}
              </a>
            )}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={segmentSelectId} className="text-sm font-medium">
              {t('segmentLabel')}
            </label>
            <select
              id={segmentSelectId}
              name={BROADCAST_FIELDS.segmentId}
              value={segmentId}
              onChange={(event) => setSegmentId(event.target.value)}
              aria-invalid={segmentError === undefined ? undefined : true}
              className="max-w-md rounded-md border border-border bg-surface px-3 py-2 text-sm"
              data-testid="broadcast-segment"
            >
              <option value="">{t('chooseSegment')}</option>
              {segments.map((segment) => (
                <option key={segment.id} value={segment.id}>
                  {segment.name}
                </option>
              ))}
            </select>
            {segmentError === undefined ? null : (
              <p role="alert" className="text-sm text-danger">
                {segmentError}
              </p>
            )}
          </div>
        )
      ) : null}

      {audience === 'custom' && custom !== undefined ? (
        custom.members === null ? (
          <p className="text-sm text-foreground-muted" data-testid="broadcast-directory-unread">
            {t('directoryUnread')}
          </p>
        ) : custom.members.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('nobodyToPick')}</p>
        ) : (
          <fieldset
            className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-md border border-border p-3"
            data-testid="broadcast-picker"
          >
            <legend className="px-1 text-sm font-medium">{t('pickLegend')}</legend>
            {custom.directoryTotal > custom.members.length ? (
              <p className="text-xs text-foreground-muted" data-testid="broadcast-picker-partial">
                {t('pickerPartial', {
                  shown: custom.members.length,
                  total: custom.directoryTotal,
                })}
              </p>
            ) : null}
            {custom.members.map((member) => (
              <label key={member.userId} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name={BROADCAST_FIELDS.userIds}
                  value={member.userId}
                  checked={picked.has(member.userId)}
                  onChange={(event) => {
                    const next = new Set(picked);
                    if (event.target.checked) next.add(member.userId);
                    else next.delete(member.userId);
                    setPicked(next);
                  }}
                />
                <span>{member.displayName ?? t('unnamed')}</span>
              </label>
            ))}
            {pickError === undefined ? null : (
              <p role="alert" className="text-sm text-danger">
                {pickError}
              </p>
            )}
          </fieldset>
        )
      ) : null}

      <Input
        name={BROADCAST_FIELDS.title}
        label={t('messageTitle')}
        hint={t('lengthHint', { max: rules.titleMaxLength })}
        maxLength={rules.titleMaxLength}
        required
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        error={errorFor(result, 'title')}
        data-testid="broadcast-title"
      />

      <div className="flex flex-col gap-1.5">
        <label htmlFor={bodyId} className="text-sm font-medium">
          {t('body')}
        </label>
        <textarea
          id={bodyId}
          name={BROADCAST_FIELDS.body}
          required
          rows={6}
          maxLength={rules.bodyMaxLength}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          aria-invalid={bodyError === undefined ? undefined : true}
          aria-describedby={`${bodyId}-hint`}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="broadcast-body"
        />
        <p id={`${bodyId}-hint`} className="text-xs text-foreground-muted">
          {bodyError ?? t('bodyHint', { used: body.length, max: rules.bodyMaxLength })}
        </p>
      </div>

      <p className="text-xs text-foreground-muted" data-testid="broadcast-limits">
        {t('limits', {
          subjectMax: rules.subjectLimit.max,
          subjectHours: rules.subjectLimit.windowHours,
          senderMax: rules.senderLimit.max,
          senderHours: rules.senderLimit.windowHours,
        })}
      </p>
      <p className="text-xs text-foreground-muted">{t('delivery')}</p>

      <Refusal
        result={result}
        namespace={broadcastMessages(subject.type)}
        toSegment={audience === 'segment'}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending} disabled={empty} data-testid="broadcast-send">
          {pending ? t('sending') : t('send')}
        </Button>
        {empty ? (
          <span className="text-sm text-foreground-muted" data-testid="broadcast-empty">
            {audience === 'custom'
              ? t('pickSomebody')
              : audience === 'segment'
                ? segmentId === ''
                  ? t('pickSegment')
                  : t('emptySegment')
                : t('emptyAudience')}
          </span>
        ) : null}
      </div>
    </form>
  );
}

/** A refusal worded by what the person can do about it — a wait, never a clock time. */
function Refusal({
  result,
  namespace,
  toSegment,
}: {
  readonly result: ActionResult<never> | undefined;
  readonly namespace: string;
  /** A send to a saved segment is refused by `broadcast_segments` too. */
  readonly toSegment: boolean;
}): React.JSX.Element | null {
  const t = useTranslations(namespace);
  if (result === undefined || result.ok) return null;
  if (result.fieldErrors.length > 0) {
    return (
      <p role="alert" className="text-sm text-danger" data-testid="broadcast-refusal">
        {t('checkFields')}
      </p>
    );
  }

  let message = result.message;
  const details = result.details;
  if (result.code === 'throttled' && details?.['resetsAt'] !== undefined) {
    const wait = broadcastWait(new Date(details['resetsAt']), new Date());
    message = t(details['scope'] === 'sender' ? 'throttledSender' : 'throttledSubject', {
      max: Number(details['max']),
      hours: Number(details['windowHours']),
      wait: t(`wait.${broadcastWaitUnits(wait)}`, { hours: wait.hours, minutes: wait.minutes }),
    });
  } else if (result.code === 'flag') {
    message = t(toSegment ? 'segmentsSwitchedOff' : 'switchedOff');
  } else if (result.code === 'empty_audience') {
    message = t('emptyAudience');
  }

  return (
    <p
      role="alert"
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
      data-testid="broadcast-refusal"
    >
      {message}
    </p>
  );
}
