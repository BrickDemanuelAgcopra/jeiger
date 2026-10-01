/**
 * RSVPs & Attendance ▸ RSVPs (`RSVP-1`, feature map §14, §40).
 *
 * Every RSVP, newest answer first — the order somebody investigating "my RSVP
 * vanished" wants, and the opposite of the attendee list's, which is
 * chronological because it is a list of who is coming.
 *
 * ## Read-only
 *
 * An RSVP is a person's own answer about their own attendance, and §14 gives no
 * Super Admin column a verb over one. What the platform decides is the *rules*
 * — the guest limits, the capacity ceiling `attendees.max` bounds, and
 * `rsvp.insights_min_cohort` — and each of those is a config row or an
 * entitlement on its own console.
 *
 * ## The event filter is the useful one
 *
 * An unfiltered list of every RSVP on the platform is rarely what anybody
 * wants; "who answered for this event" is. The filter takes an event id because
 * that is what an operator arrives with — from a case, from an organizer's
 * message, or from the Events console.
 *
 * ## The registration form builder's Super Admin column (P100g)
 *
 * Feature map §27 row 3 gives the Super Admin "field types, max questions,
 * sensitive-field restrictions, retention, export/consent permissions" over
 * the form builder (P100d, ADR-139). §40 gives it no node of its own, so it
 * goes on the page that already holds the answers those rules govern: the
 * `registration_form_builder` flag and the `registration.forms` cell
 * explained, and the `rsvp.*` rows the builder reads edited through the one
 * config editor. The list stays read-only; only the rows are edited.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { RSVP_STATUSES, type RsvpStatus } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import {
  FORM_BUILDER_FEATURES,
  FORM_BUILDER_FLAGS,
  FORM_BUILDER_KEYS,
} from '@/lib/network-consoles';
import { can } from '@/lib/operator';
import { listRsvps } from '@/lib/server/community';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'RSVPs' };

function tone(status: RsvpStatus): 'neutral' | 'success' | 'warning' {
  if (status === 'going') return 'success';
  if (status === 'maybe') return 'warning';
  return 'neutral';
}

export default async function RsvpsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const eventId = one(params['eventId']);
  const status = RSVP_STATUSES.find((value) => value === one(params['status']));

  const [rsvps, session, settings, flags] = await Promise.all([
    listRsvps({
      ...(eventId === undefined ? {} : { eventId }),
      ...(status === undefined ? {} : { status: [status as RsvpStatus] }),
    }),
    currentSession(),
    listConfig(),
    listFlags(),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="RSVPs"
        description="Answers people have given about their own attendance, newest first. Read-only: §14 gives the Super Admin the rules — guest limits, the capacity ceiling and the insights cohort — and not somebody else’s answer."
      />

      <Panel
        title="RSVPs"
        description={
          rsvps.ok
            ? pageSummary(rsvps.data.items.length, rsvps.data.total, 'RSVPs on this page')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Input
              name="eventId"
              label="Event"
              defaultValue={eventId ?? ''}
              placeholder="Event id"
            />
            <Select
              name="status"
              label="Answer"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...RSVP_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {rsvps.ok ? (
          <DataTable
            caption="RSVPs, with the account that gave each answer"
            columns={[
              { key: 'who', header: 'Account' },
              { key: 'event', header: 'Event', mono: true },
              { key: 'status', header: 'Answer' },
              { key: 'guests', header: 'Guests', numeric: true },
              { key: 'answers', header: 'Form answers', numeric: true },
              { key: 'when', header: 'Answered', mono: true },
            ]}
            rows={rsvps.data.items.map((rsvp) => ({
              key: rsvp.id,
              cells: {
                who:
                  rsvp.displayName === null ? (
                    // The answer still exists — this console is where somebody
                    // goes to prove it does — so an unnamed account is shown by
                    // its id rather than dropped.
                    <span className="font-mono text-xs text-foreground-muted">{rsvp.userId}</span>
                  ) : (
                    <span className="font-medium">{rsvp.displayName}</span>
                  ),
                event: rsvp.eventId,
                status: <Badge tone={tone(rsvp.status)}>{rsvp.status}</Badge>,
                guests: rsvp.guests,
                answers: rsvp.answers.length === 0 ? <Dash /> : rsvp.answers.length,
                when: rsvp.respondedAt.slice(0, 16).replace('T', ' '),
              },
            }))}
            empty={
              eventId === undefined && status === undefined
                ? 'No RSVP has been given yet.'
                : 'No RSVP matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={rsvps.reason} />
        )}
      </Panel>

      <Panel title="Where the rules are">
        <p className="text-sm text-foreground-muted">
          How many guests one RSVP may bring, and the cohort below which the organizer’s insights
          are suppressed (<span className="font-mono">rsvp.insights_min_cohort</span>), are{' '}
          <span className="font-mono">config</span> rows on{' '}
          <Link href="/system/global-settings" className="underline underline-offset-2">
            System ▸ Global Settings
          </Link>
          . The capacity an organizer may set is bounded by the{' '}
          <span className="font-mono">attendees.max</span> limit on{' '}
          <Link href="/subscriptions/entitlements" className="underline underline-offset-2">
            Subscriptions ▸ Entitlements
          </Link>{' '}
          — a limit on a setting rather than on a count, so it is checked where the organizer sets
          capacity and not as people answer.
        </p>
      </Panel>

      <Panel
        title="Registration forms"
        description="What an organizer’s form may ask (§27 row 3). Each rule is read when a form is saved or answered; changing one never rewrites a form already saved."
      >
        <ul className="space-y-2 text-sm text-foreground-muted">
          {FORM_BUILDER_FLAGS.map((entry) => {
            const flag = flags.ok ? flags.data.find((row) => row.key === entry.key) : undefined;
            return (
              <li key={entry.key}>
                Flag <span className="font-mono">{entry.key}</span> is{' '}
                <strong>
                  {!flags.ok
                    ? 'unreadable here'
                    : flag === undefined
                      ? 'not catalogued in this database'
                      : flag.state}
                </strong>
                . {entry.decides}
              </li>
            );
          })}
          {FORM_BUILDER_FEATURES.map((entry) => (
            <li key={entry.key}>
              Plan cell <span className="font-mono">{entry.key}</span>. {entry.decides}
            </li>
          ))}
          <li>
            <strong>Sensitive questions</strong> — a question whose label uses a word in{' '}
            <span className="font-mono">rsvp.form_sensitive_fields</span> must declare its category,
            is never required, is not asked where the category is refused for the respondent&rsquo;s
            region, and stays off the answers file unless{' '}
            <span className="font-mono">rsvp.answers_export</span> says otherwise.
          </li>
          <li>
            <strong>Retention</strong> —{' '}
            <span className="font-mono">rsvp.answer_retention_days</span> ships unset, which keeps
            every answer: no document names a period, and a guessed one would delete what people
            told an organizer on a date nobody chose. Set, the daily sweep at{' '}
            <span className="font-mono">rsvp.answer_retention_cron</span> clears an event&rsquo;s
            answers once it ended that many days ago, and keeps the RSVPs and the form.
          </li>
        </ul>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        keys={[...FORM_BUILDER_KEYS]}
        emptyMessage="No registration form settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
