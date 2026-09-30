/**
 * One call the AI receptionist took (P99c · `AIP-1`; feature map §23): who
 * called and how to call them back, what came of it, the message and lead
 * answers, what was texted and done, the conversation as the receptionist
 * heard it, the transcript and summary, whether the recording is still kept —
 * and blocking the caller.
 *
 * Reading is never gated (ADR-089 §2), and neither is blocking. Block is drawn
 * only where the call carries a number (`callerControlFor`): the API blocks by
 * the caller's blind index, which a withheld number never had and retention
 * erases with the number. Past retention the words are gone, and the page says
 * so rather than drawing empty sections. A transcript and summary that do not
 * exist yet say which of the two reasons applies: none is produced for an
 * unanswered call, and the prompt may not be written (q891).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { CallerBlockForm } from '@/components/receptionist/receptionist-forms';
import { ReceptionistTabs } from '@/components/receptionist/receptionist-tabs';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import {
  RECEPTIONIST_PERMISSION,
  callerControlFor,
  receptionistPath,
  telHref,
} from '@/lib/receptionist';
import { membership } from '@/lib/server/memberships';
import { receptionistCall } from '@/lib/server/receptionist';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('receptionist');
  return { title: t('call.title') };
}

export default async function ReceptionistCallPage({
  params,
}: {
  readonly params: Promise<{ businessId: string; callId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId, callId }, t, format] = await Promise.all([
    params,
    getTranslations('receptionist'),
    getFormatter(),
  ]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, RECEPTIONIST_PERMISSION)) {
    return <PermissionRequired permission={RECEPTIONIST_PERMISSION} />;
  }

  const call = await receptionistCall(businessId, callId);
  if (!call.ok && call.reason === 'not_found') notFound();

  return (
    <>
      <PageHeader title={t('call.title')} />
      <ReceptionistTabs businessId={businessId} active="calls" />
      <p className="text-sm">
        <Link
          href={receptionistPath(businessId, 'calls') as Route}
          prefetch={false}
          className="text-link underline underline-offset-2"
        >
          {t('call.back')}
        </Link>
      </p>

      {!call.ok ? (
        <Panel title={t('call.title')}>
          <ReadNotice reason={call.reason} />
        </Panel>
      ) : (
        <>
          <Panel title={t('call.caller')}>
            <dl
              className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]"
              data-testid="call-facts"
            >
              <dt className="text-foreground-muted">{t('call.number')}</dt>
              <dd data-testid="call-number">
                {telHref(call.data.callerNumber) === null ? (
                  t('calls.noNumber')
                ) : (
                  <a
                    href={telHref(call.data.callerNumber) ?? undefined}
                    className="text-link underline underline-offset-2"
                  >
                    {t('call.callBack', { number: call.data.callerNumber ?? '' })}
                  </a>
                )}
              </dd>
              <dt className="text-foreground-muted">{t('call.name')}</dt>
              <dd>{call.data.callerName ?? t('call.noName')}</dd>
              <dt className="text-foreground-muted">{t('calls.when')}</dt>
              <dd>
                {format.dateTime(new Date(call.data.startedAt), {
                  dateStyle: 'full',
                  timeStyle: 'short',
                })}
              </dd>
              <dt className="text-foreground-muted">{t('calls.outcome')}</dt>
              <dd>
                {call.data.outcome === null ? (
                  t('calls.inProgress')
                ) : (
                  <Badge size="sm" data-testid="call-outcome" data-outcome={call.data.outcome}>
                    {t(`outcomes.${call.data.outcome}`)}
                  </Badge>
                )}
              </dd>
              <dt className="text-foreground-muted">{t('calls.duration')}</dt>
              <dd>
                {call.data.durationSeconds === null
                  ? '—'
                  : t('calls.seconds', {
                      minutes: Math.floor(call.data.durationSeconds / 60),
                      seconds: call.data.durationSeconds % 60,
                    })}
              </dd>
              <dt className="text-foreground-muted">{t('calls.language')}</dt>
              <dd>{call.data.language}</dd>
            </dl>
            <div className="mt-4 space-y-2" data-testid="call-block">
              {call.data.blocked ? (
                <p className="text-sm" data-testid="call-blocked">
                  {t('call.isBlocked')}
                </p>
              ) : null}
              {(() => {
                const verb = callerControlFor(call.data);
                return verb === null ? (
                  <p className="text-sm text-foreground-muted">{t('call.cannotBlock')}</p>
                ) : (
                  <CallerBlockForm
                    businessId={businessId}
                    callId={call.data.id}
                    verb={verb}
                    csrfField={<CsrfField />}
                  />
                );
              })()}
            </div>
          </Panel>

          {call.data.redacted ? (
            <Panel title={t('call.words')}>
              <p className="text-sm" data-testid="call-redacted">
                {t('call.redacted')}
              </p>
            </Panel>
          ) : (
            <>
              <Panel title={t('call.message')}>
                {call.data.message === null ? (
                  <EmptyNotice>{t('call.noMessage')}</EmptyNotice>
                ) : (
                  <p className="whitespace-pre-wrap text-sm" data-testid="call-message">
                    {call.data.message}
                  </p>
                )}
              </Panel>

              {call.data.lead.length === 0 ? null : (
                <Panel title={t('call.lead')}>
                  <dl className="space-y-3 text-sm" data-testid="call-lead">
                    {call.data.lead.map((answer) => (
                      <div key={answer.question}>
                        <dt className="font-medium">{answer.question}</dt>
                        <dd className="whitespace-pre-wrap">{answer.answer}</dd>
                      </div>
                    ))}
                  </dl>
                </Panel>
              )}

              {call.data.links.length === 0 && call.data.skills.length === 0 ? null : (
                <Panel title={t('call.done')}>
                  <ul className="list-inside list-disc text-sm" data-testid="call-done">
                    {call.data.links.map((link) => (
                      <li key={`link-${link}`}>{t('call.linkSent', { link })}</li>
                    ))}
                    {call.data.skills.map((skill) => (
                      <li key={`skill-${skill}`}>{t('call.skillUsed', { skill })}</li>
                    ))}
                  </ul>
                </Panel>
              )}

              <Panel title={t('call.summary')}>
                {call.data.summary === null ? (
                  <EmptyNotice>{t('call.noSummary')}</EmptyNotice>
                ) : (
                  <p className="whitespace-pre-wrap text-sm" data-testid="call-summary">
                    {call.data.summary}
                  </p>
                )}
              </Panel>

              <Panel title={t('call.conversation')} description={t('call.conversationHint')}>
                {call.data.turns.length === 0 ? (
                  <EmptyNotice>{t('call.noTurns')}</EmptyNotice>
                ) : (
                  <ol className="space-y-2 text-sm" data-testid="call-turns">
                    {call.data.turns.map((turn, index) => (
                      // oxlint-disable-next-line react/no-array-index-key -- a turn has no id; the order is the conversation.
                      <li key={index} className="flex gap-2">
                        <span className="w-20 shrink-0 font-medium">
                          {turn.role === 'caller' ? t('call.callerSaid') : t('call.agentSaid')}
                        </span>
                        <span className="whitespace-pre-wrap">{turn.text}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </Panel>

              <Panel title={t('call.transcript')}>
                {call.data.transcript === null ? (
                  <EmptyNotice>
                    {call.data.recording === 'none'
                      ? t('call.noRecording')
                      : t('call.noTranscript')}
                  </EmptyNotice>
                ) : (
                  <p className="whitespace-pre-wrap text-sm" data-testid="call-transcript">
                    {call.data.transcript}
                  </p>
                )}
              </Panel>
            </>
          )}

          <Panel title={t('call.recording')}>
            <p
              className="text-sm"
              data-testid="call-recording"
              data-recording={call.data.recording}
            >
              {t(`call.recordings.${call.data.recording}`)}
            </p>
          </Panel>
        </>
      )}
    </>
  );
}
