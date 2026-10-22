/**
 * The Segments section's two pages, for either owner (P100k · TASK-100k over
 * P100e; `NET-1`'s "member segmentation & campaigns", feature map §27 row 3,
 * §32; ADR-140). The group's `/g/:id/segments` and the network's
 * `/n/:id/segments` are each their own gate plus these views (TASK-100i's
 * rule: generalise the section, don't copy it).
 *
 * - **The list** is never behind `broadcast_segments`: a subject's segments
 *   are read, opened and deleted with it off, the broadcasts' posture.
 * - **The builder** is drawn only with the flag on for this viewer
 *   (`myFlagsOf`); a save, a change and a count are the API's to refuse, and a
 *   flag switched off a moment ago is worded by the refusal.
 * - **One segment** shows its rules, its count now (flag on) and the builder
 *   to rename and re-rule it, then the delete.
 *
 * Campaigns are not here: a campaign is a broadcast to a segment, sent from
 * the Broadcasts section's composer and listed in its history (ADR-140 §1).
 */

import { getLocale, getTranslations } from 'next-intl/server';
import Link from 'next/link';

import { glassFrames } from '@jeiger/ui';

import { glassAs } from '@/components/glass';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { SegmentBuilder } from '@/components/segments/segment-builder';
import { SegmentDeleteForm } from '@/components/segments/segment-delete';
import { SegmentRulesSummary } from '@/components/segments/segment-rules-summary';
import { broadcastsPath, type ConsoleBroadcastSubject } from '@/lib/broadcast-form';
import {
  SEGMENT_DONE,
  SEGMENT_DONE_PARAM,
  segmentsPath,
  type SegmentDone,
} from '@/lib/segment-form';
import { myFlagsOf } from '@/lib/server/flags';
import { savedSegmentCount, segmentChoices, segmentOf, segmentsOf } from '@/lib/server/segments';

function doneOf(query: Record<string, string | string[] | undefined>): SegmentDone | undefined {
  const raw = query[SEGMENT_DONE_PARAM];
  return SEGMENT_DONE.find((value) => value === raw);
}

export async function SegmentsView({
  subject,
  query,
}: {
  readonly subject: ConsoleBroadcastSubject;
  readonly query: Record<string, string | string[] | undefined>;
}): Promise<React.JSX.Element> {
  const [t, locale, flags, segments] = await Promise.all([
    getTranslations('segments'),
    getLocale(),
    myFlagsOf(['broadcast_segments']),
    segmentsOf(subject),
  ]);
  const open = flags.broadcast_segments;
  const choices = await segmentChoices(subject, locale);
  const done = doneOf(query);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle', { subject: subject.type })} />

      {done === undefined ? null : (
        <output
          className={glassAs(glassFrames.strip, 'block px-3 py-2 text-sm')}
          data-testid="segment-done"
        >
          {t(`done.${done}`)}
        </output>
      )}

      <Panel title={t('saved')} description={t('campaignHint')}>
        {!segments.ok ? (
          <ReadNotice reason={segments.reason} />
        ) : segments.data.items.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <TableScroll>
            <table className="w-full text-left text-sm" data-testid="segment-list">
              <caption className="sr-only">{t('caption')}</caption>
              <thead className="text-xs text-foreground-muted">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {t('name')}
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {t('rules')}
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    {t('updated')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {segments.data.items.map((segment) => (
                  <tr key={segment.id} data-testid="segment-row" data-segment-id={segment.id}>
                    <td className="py-2 pr-3 align-top">
                      <Link
                        href={segmentsPath(subject, segment.id)}
                        className="font-medium underline"
                      >
                        {segment.name}
                      </Link>
                    </td>
                    <td className="py-2 pr-3 align-top">
                      <SegmentRulesSummary rules={segment.rules} choices={choices} />
                    </td>
                    <td className="py-2 align-top text-foreground-muted">
                      {when.format(new Date(segment.updatedAt))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
        <p className="mt-3 text-sm">
          <Link href={broadcastsPath(subject)} className="underline">
            {t('toBroadcasts')}
          </Link>
        </p>
      </Panel>

      <Panel title={t('new')}>
        {open ? (
          <SegmentBuilder
            subject={subject}
            csrfField={<CsrfField />}
            choices={choices}
            locale={locale}
          />
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="segments-off">
            {t('off')}
          </p>
        )}
      </Panel>
    </>
  );
}

export async function SegmentView({
  subject,
  segmentId,
}: {
  readonly subject: ConsoleBroadcastSubject;
  readonly segmentId: string;
}): Promise<React.JSX.Element> {
  const [t, locale, flags, segment] = await Promise.all([
    getTranslations('segments'),
    getLocale(),
    myFlagsOf(['broadcast_segments']),
    segmentOf(segmentId),
  ]);
  const back = (
    <p className="text-sm">
      <Link href={segmentsPath(subject)} className="underline">
        {t('back')}
      </Link>
    </p>
  );
  // The API authorises a segment at its own subject; this page is one subject's.
  if (
    !segment.ok ||
    segment.data.subjectType !== subject.type ||
    segment.data.subjectId !== subject.id
  ) {
    return (
      <>
        <PageHeader title={t('title')} />
        <ReadNotice reason={segment.ok ? 'not_found' : segment.reason} />
        {back}
      </>
    );
  }

  const open = flags.broadcast_segments;
  const [choices, count] = await Promise.all([
    segmentChoices(subject, locale),
    open ? savedSegmentCount(segmentId) : Promise.resolve(undefined),
  ]);

  return (
    <>
      <PageHeader title={segment.data.name} description={t('segmentSubtitle')} />
      {back}

      <Panel title={t('rules')}>
        <SegmentRulesSummary rules={segment.data.rules} choices={choices} />
        {count === undefined ? null : (
          <p className="mt-3 text-sm" data-testid="segment-saved-count">
            {count.ok
              ? t('countNow', { count: count.data.count, population: count.data.population })
              : t('countUnavailable')}
          </p>
        )}
      </Panel>

      <Panel title={t('change')}>
        {open ? (
          <SegmentBuilder
            subject={subject}
            csrfField={<CsrfField />}
            choices={choices}
            locale={locale}
            segment={segment.data}
          />
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="segments-off">
            {t('offChange')}
          </p>
        )}
      </Panel>

      <Panel title={t('delete.title')}>
        <SegmentDeleteForm subject={subject} segmentId={segmentId} csrfField={<CsrfField />} />
      </Panel>
    </>
  );
}
