/**
 * `jeiger://projects/:projectId` — one quote request (TASK-094f · `SVC-1`,
 * feature map §21 rows 1–3 "Consumer": "photos, save, send to one / multiple
 * businesses (Nearby Jobs), compare quotes, status, hire, close/cancel,
 * broadcast updates"; the web's `/projects/:id`).
 *
 * The path `business.quote_received` links to (`serviceProjectPath`), so it is
 * not a free choice; `test/p94f-services-api.test.ts` resolves it to this file.
 *
 * ## One screen for the whole life of a request
 *
 * A draft shows its details, its photos and Send; once sent it shows the
 * businesses it reached, the ranked comparison `GET …/quotes` answered, the
 * updates sent to them, and Close/Withdraw. Which of those exist is
 * `serviceProjectActions(status)` and whether Hire is drawn is
 * `canHireServiceLead` — the tables `ProjectService` asks under its row lock,
 * shared with the web — never a list written here. The comparison is drawn in
 * the API's order with its badges; nothing is re-ranked.
 *
 * ## Every write re-reads
 *
 * A send, a hire, a close and an update each change what the screen shows, so
 * each re-reads the project and says what it did (a closed list, the web's
 * `?done=`). A refusal stays beside its control with what was typed.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  canHireServiceLead,
  serviceAnswerText,
  serviceDeliveryRefusalsOf,
  serviceProjectActions,
  type ServiceDeliveryRefused,
  type ServiceMatch,
  type ServiceProject,
  type ServiceProjectLead,
  type ServiceQuoteComparison,
} from '@jeiger/contracts';
import { Badge, Button, Card, Checkbox, Input, useTheme } from '@jeiger/ui-native';

import { Notice } from '@/components/dating/parts';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { ProjectPhotos } from '@/components/services/ProjectPhotos';
import { ApiError } from '@/lib/api/client';
import { business as listing } from '@/lib/api/discovery';
import { isRefused, refusalOf, type Read } from '@/lib/api/refusal';
import {
  broadcastUpdate,
  cancelProject,
  closeProject,
  hireLead,
  myProject,
  projectLeads,
  projectMatches,
  projectPhotos,
  projectQuotes,
  projectUpdates,
  sendProject,
  serviceCategory,
  type ProjectPhoto,
  type ProjectUpdate,
} from '@/lib/api/services';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import {
  DELIVERY_REFUSAL_LABEL,
  LEAD_STATUS_LABEL,
  PROJECT_STATUS_LABEL,
  QUOTE_BADGE_LABEL,
  TIMING_LABEL,
  budgetSentence,
  calendarDateLabel,
  instantDateLabel,
  quotePriceSentence,
  serviceMatchDetail,
  serviceRefusalSentence,
} from '@/lib/services-copy';
import {
  businessBookPath,
  readIdParam,
  readOutcomeParam,
  type ProjectOutcome,
} from '@/lib/services-routes';

/** What each outcome says — the web's `project.outcomes`. */
const OUTCOME_SENTENCE = {
  saved: 'Saved. Add photos if they help, then send it.',
  sent: 'Sent. Businesses that take it will answer here.',
  hired: 'Hired. The others have been told.',
  closed: 'Closed. The businesses have been told.',
  cancelled: 'Withdrawn. The businesses have been told.',
  broadcast: 'Your update was sent to every business still on the request.',
  photos: 'Photos saved.',
} as const satisfies Record<ProjectOutcome, string>;

interface Loaded {
  readonly project: Read<ServiceProject>;
  readonly categoryName: string | null;
  readonly photos: readonly ProjectPhoto[];
  readonly leads: readonly ServiceProjectLead[];
  readonly comparison: ServiceQuoteComparison | null;
  readonly updates: readonly ProjectUpdate[];
  /** Listing slugs by business id, for Book — a business with no page has none. */
  readonly slugs: Readonly<Record<string, string>>;
  /** The listing the request started from, unless it already holds a lead. */
  readonly candidate: { readonly id: string; readonly name: string } | null;
  /**
   * TASK-321b: businesses that could take the request, best responders first,
   * without the one it started from. Empty when the project cannot be sent.
   */
  readonly matches: readonly ServiceMatch[];
}

export default function ProjectScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ projectId: string; business?: string; done?: string }>();
  const projectId = params.projectId;
  const businessId = readIdParam(params.business);
  const [outcome, setOutcome] = useState<ProjectOutcome | undefined>(readOutcomeParam(params.done));

  const load = useCallback(async (): Promise<Loaded> => {
    const project = await myProject(projectId);
    if (project === null || isRefused(project)) {
      return {
        project,
        categoryName: null,
        photos: [],
        leads: [],
        comparison: null,
        updates: [],
        slugs: {},
        candidate: null,
        matches: [],
      };
    }
    const draft = project.status === 'draft';
    const sendable = serviceProjectActions(project.status).includes('send');
    const [category, photos, leads, comparison, updates, matches] = await Promise.all([
      serviceCategory(project.categoryId),
      projectPhotos(project.id),
      draft ? Promise.resolve(null) : projectLeads(project.id),
      draft ? Promise.resolve(null) : projectQuotes(project.id),
      draft ? Promise.resolve(null) : projectUpdates(project.id),
      // TASK-321b: never throws — a failed read is no suggestions.
      sendable ? projectMatches(project.id) : Promise.resolve(null),
    ]);
    const leadList = leads === null || isRefused(leads) ? [] : leads;
    const compared = comparison === null || isRefused(comparison) ? null : comparison;
    const offered = new Set(leadList.map((lead) => lead.businessId));
    const wanted = [
      ...new Set([
        ...(compared?.items.map((item) => item.lead.businessId) ?? []),
        ...(businessId !== undefined && sendable && !offered.has(businessId) ? [businessId] : []),
      ]),
    ];
    const listings = await Promise.all(
      wanted.map(async (id) => [id, await listing(id).catch(() => null)] as const),
    );
    const byId = new Map(listings);
    const from = businessId === undefined ? null : (byId.get(businessId) ?? null);
    return {
      project,
      categoryName: category?.name ?? null,
      photos,
      leads: leadList,
      comparison: compared,
      updates: updates === null || isRefused(updates) ? [] : updates,
      slugs: Object.fromEntries(
        listings.flatMap(([id, page]) => (page === null ? [] : [[id, page.slug]])),
      ),
      candidate: from === null || offered.has(from.id) ? null : { id: from.id, name: from.name },
      matches: (matches?.items ?? []).filter((match) => match.businessId !== from?.id),
    };
  }, [projectId, businessId]);
  const read = useDatingRead(load);

  const after = (done: ProjectOutcome) => async (): Promise<void> => {
    setOutcome(done);
    await read.reload();
  };

  if (read.value === undefined) {
    return (
      <Screen testID="project-screen">
        <ScreenHeader title="Quote request" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { project } = read.value;
  if (project === null || isRefused(project)) {
    return (
      <Screen testID="project-screen">
        <ScreenHeader title="Quote request" />
        <Text style={{ ...theme.type.body, padding: theme.space[4] }} testID="project-missing">
          {project === null ? 'That request could not be found.' : project.message}
        </Text>
      </Screen>
    );
  }

  const actions = serviceProjectActions(project.status);
  const draft = project.status === 'draft';
  const words = { yes: 'Yes', no: 'No', none: 'Not answered' };
  const muted = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  const quoted = new Set(read.value.comparison?.items.map((item) => item.lead.id) ?? []);

  return (
    <Screen testID="project-screen">
      <ScreenHeader title={project.title} />
      <ScrollView
        contentContainerStyle={{ padding: theme.space[4], gap: theme.space[6] }}
        keyboardShouldPersistTaps="handled"
        testID="project-scroll"
      >
        <View style={{ gap: theme.space[2] }}>
          <View style={{ flexDirection: 'row' }}>
            <Badge testID="project-status">{PROJECT_STATUS_LABEL[project.status]}</Badge>
          </View>
          {project.status === 'open' && project.expiresAt !== null ? (
            <Text style={muted}>{`Open until ${instantDateLabel(project.expiresAt)}`}</Text>
          ) : null}
          {outcome === undefined ? null : (
            <Notice testID="project-outcome">{OUTCOME_SENTENCE[outcome]}</Notice>
          )}
        </View>

        <View style={{ gap: theme.space[2] }} testID="project-details">
          <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Details</Text>
          <Text style={theme.type.body}>{project.description}</Text>
          <Fact
            label="Kind of job"
            value={read.value.categoryName ?? 'A kind of job no longer listed'}
          />
          <Fact
            label="When"
            value={
              project.timing === 'on_date' && project.desiredDate !== null
                ? calendarDateLabel(project.desiredDate)
                : TIMING_LABEL[project.timing]
            }
          />
          <Fact label="Budget" value={budgetSentence(project.budget)} />
          <Fact label="Area" value={project.locationLabel} testID="project-area" />
          {project.questions.map((question) => (
            <Fact
              key={question.key}
              label={question.label}
              value={serviceAnswerText(question, project.answers[question.key], words)}
              testID={`project-answer-${question.key}`}
            />
          ))}
          {actions.includes('edit') ? (
            <Button
              variant="ghost"
              size="sm"
              onPress={() =>
                router.push(
                  `/projects/${encodeURIComponent(project.id)}/edit${businessId === undefined ? '' : `?business=${businessId}`}`,
                )
              }
              testID="project-edit"
            >
              Edit details
            </Button>
          ) : null}
        </View>

        <ProjectPhotos
          project={project}
          photos={read.value.photos}
          editable={draft}
          onChanged={() => void after('photos')()}
        />

        {actions.includes('send') ? (
          <SendPanel
            project={project}
            candidate={read.value.candidate}
            matches={read.value.matches}
            onSent={() => void after('sent')()}
          />
        ) : null}

        {draft ? null : (
          <>
            <Comparison
              project={project}
              comparison={read.value.comparison}
              slugs={read.value.slugs}
              onHired={after('hired')}
            />
            <View style={{ gap: theme.space[2] }} testID="project-leads">
              <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
                Businesses on this request
              </Text>
              {read.value.leads.length === 0 ? (
                <Text style={muted} testID="project-no-leads">
                  {project.nearbyOptIn
                    ? 'No business has it yet. Businesses nearby can still find it.'
                    : 'No business has it yet.'}
                </Text>
              ) : (
                read.value.leads.map((lead) => (
                  <View
                    key={lead.id}
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      gap: theme.space[2],
                    }}
                    testID={`project-lead-${lead.status}`}
                  >
                    <Text style={theme.type.bodySm}>{lead.businessName ?? 'A business'}</Text>
                    <Text style={muted}>{LEAD_STATUS_LABEL[lead.status]}</Text>
                    {!quoted.has(lead.id) && lead.conversationId !== null ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onPress={() => router.push(`/messages/${lead.conversationId ?? ''}`)}
                      >
                        Message
                      </Button>
                    ) : null}
                  </View>
                ))
              )}
            </View>
          </>
        )}

        {actions.includes('broadcast') ? (
          <BroadcastPanel
            projectId={project.id}
            updates={read.value.updates}
            onSent={after('broadcast')}
          />
        ) : null}

        {actions.includes('close') || actions.includes('cancel') ? (
          <FinishPanel
            projectId={project.id}
            canClose={actions.includes('close')}
            canCancel={actions.includes('cancel')}
            onClosed={after('closed')}
            onCancelled={after('cancelled')}
          />
        ) : null}

        <Button variant="ghost" size="sm" onPress={() => router.push('/projects')}>
          All your requests
        </Button>
      </ScrollView>
    </Screen>
  );
}

function Fact({
  label,
  value,
  testID,
}: {
  readonly label: string;
  readonly value: string;
  readonly testID?: string;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[1] }}>
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>{label}</Text>
      <Text style={theme.type.bodySm} testID={testID}>
        {value}
      </Text>
    </View>
  );
}

/* -------------------------------------------------------------------- send */

/**
 * Send to the listing the request started from, to any of the businesses that
 * could take it, and optionally to Nearby Jobs. A refused business is drawn
 * beside its reason — from the result when others were delivered, or from the
 * refusal's `details.refused` when none could take it.
 *
 * TASK-321b: the suggested businesses are offered **unticked** — the person
 * chooses — each with how far it is and how it answers, and one that paid to
 * be suggested first says so. The send still checks every one of them, and
 * `services.lead_rules`' cap is the API's to apply: a business over it comes
 * back under "Not sent to".
 */
function SendPanel({
  project,
  candidate,
  matches,
  onSent,
}: {
  readonly project: ServiceProject;
  readonly candidate: { readonly id: string; readonly name: string } | null;
  readonly matches: readonly ServiceMatch[];
  readonly onSent: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const [include, setInclude] = useState(true);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [nearby, setNearby] = useState(project.nearbyOptIn);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState<readonly ServiceDeliveryRefused[]>([]);
  const names: Record<string, string> = {
    ...Object.fromEntries(matches.map((match) => [match.businessId, match.name])),
    ...(candidate === null ? {} : { [candidate.id]: candidate.name }),
  };
  // Only what is still offered: a re-read may have dropped a business that was ticked.
  const chosen = matches
    .map((match) => match.businessId)
    .filter((businessId) => picked.includes(businessId));

  const send = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setRefused([]);
    try {
      const result = await sendProject(
        project.id,
        [...(candidate !== null && include ? [candidate.id] : []), ...chosen],
        nearby,
      );
      setRefused(result.refused);
      onSent();
    } catch (caught) {
      const refusal = refusalOf(caught, 'That request could not be sent.');
      setProblem(serviceRefusalSentence(refusal.code, refusal.message));
      if (caught instanceof ApiError)
        setRefused(serviceDeliveryRefusalsOf(caught.envelope.details));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[3] }} testID="send-panel">
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
        {project.status === 'draft' ? 'Send your request' : 'Send to more businesses'}
      </Text>
      {candidate === null && matches.length === 0 ? (
        <Text
          style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          testID="send-no-business"
        >
          To send it to a particular business, open its page and choose Request a quote.
        </Text>
      ) : null}
      {candidate === null ? null : (
        <Checkbox
          checked={include}
          onChange={setInclude}
          label={candidate.name}
          testID="send-business"
        />
      )}
      {matches.map((match) => (
        <Checkbox
          key={match.businessId}
          checked={picked.includes(match.businessId)}
          onChange={(checked) =>
            setPicked((current) =>
              checked
                ? [...current.filter((id) => id !== match.businessId), match.businessId]
                : current.filter((id) => id !== match.businessId),
            )
          }
          label={match.name}
          description={serviceMatchDetail(match)}
          testID={`send-match-${match.businessId}`}
        />
      ))}
      <Checkbox
        checked={nearby}
        onChange={setNearby}
        label="Let businesses nearby find it"
        description="Matching businesses in your area can ask to quote."
        testID="send-nearby"
      />
      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.danger }}
          testID="send-problem"
        >
          {problem}
        </Text>
      )}
      {refused.length === 0 ? null : (
        <View style={{ gap: theme.space[1] }} testID="send-refused">
          <Text style={theme.type.label}>Not sent to:</Text>
          {refused.map((entry) => (
            <Text key={entry.businessId} style={theme.type.bodySm} testID="send-refused-business">
              {`${names[entry.businessId] ?? 'A business'} — ${DELIVERY_REFUSAL_LABEL[entry.reason]}`}
            </Text>
          ))}
        </View>
      )}
      <Button loading={busy} onPress={() => void send()} testID="send-submit">
        Send
      </Button>
    </View>
  );
}

/* ------------------------------------------------------------------ quotes */

/**
 * The ranked comparison `GET …/quotes` answered — the API's order and its
 * badges, never re-ranked. Each quote carries its message, its thread, Book
 * (when the business has a page) and Hire where `canHireServiceLead` allows.
 */
function Comparison({
  project,
  comparison,
  slugs,
  onHired,
}: {
  readonly project: ServiceProject;
  readonly comparison: ServiceQuoteComparison | null;
  readonly slugs: Readonly<Record<string, string>>;
  readonly onHired: () => Promise<void>;
}): React.JSX.Element {
  const theme = useTheme();
  const [hiring, setHiring] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const items = comparison?.items ?? [];
  const muted = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const hire = async (leadId: string): Promise<void> => {
    setHiring(leadId);
    setProblem(null);
    try {
      await hireLead(project.id, leadId);
      await onHired();
    } catch (caught) {
      const refusal = refusalOf(caught, 'That business could not be hired.');
      setProblem(serviceRefusalSentence(refusal.code, refusal.message));
    } finally {
      setHiring(null);
    }
  };

  return (
    <View style={{ gap: theme.space[3] }} testID="project-quotes">
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Compare quotes</Text>
      {items.length === 0 ? (
        <Text
          style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          testID="quotes-none"
        >
          No quotes yet — each business’s answer appears here.
        </Text>
      ) : (
        items.map((entry) => {
          const quote = entry.lead.quote;
          const name = entry.lead.businessName ?? 'A business';
          const slug = slugs[entry.lead.businessId];
          const canHire = canHireServiceLead({
            projectStatus: project.status,
            leadStatus: entry.lead.status,
            quoteExpired: entry.expired,
          });
          return (
            <Card variant="glass" key={entry.lead.id} testID={`quote-${String(entry.rank)}`}>
              <View style={{ gap: theme.space[2] }}>
                <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
                  {`#${String(entry.rank)} ${name}`}
                </Text>
                {entry.badges.length === 0 && !entry.expired ? null : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[1] }}>
                    {entry.badges.map((badge) => (
                      <Badge key={badge} size="sm" testID={`quote-badge-${badge}`}>
                        {QUOTE_BADGE_LABEL[badge]}
                      </Badge>
                    ))}
                    {entry.expired ? <Badge size="sm">Expired</Badge> : null}
                  </View>
                )}
                {quote === null ? null : (
                  <>
                    <Text style={theme.type.price} testID="quote-price">
                      {quotePriceSentence(quote)}
                    </Text>
                    <Text style={theme.type.bodySm}>{quote.message}</Text>
                    <Text style={muted}>
                      {[
                        quote.earliestStart === null
                          ? null
                          : `Can start ${calendarDateLabel(quote.earliestStart)}`,
                        `Valid until ${instantDateLabel(quote.validUntil)}`,
                        quote.availabilityNote,
                      ]
                        .filter((part): part is string => part !== null)
                        .join(' · ')}
                    </Text>
                  </>
                )}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                  {entry.lead.conversationId === null ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onPress={() => router.push(`/messages/${entry.lead.conversationId ?? ''}`)}
                      accessibilityLabel={`Message ${name}`}
                    >
                      Message
                    </Button>
                  )}
                  {slug === undefined ? null : (
                    <Button
                      variant="secondary"
                      size="sm"
                      onPress={() => router.push(businessBookPath(slug, entry.lead.id))}
                      testID="quote-book"
                    >
                      Book an appointment
                    </Button>
                  )}
                  {canHire ? (
                    <Button
                      size="sm"
                      loading={hiring === entry.lead.id}
                      disabled={hiring !== null}
                      onPress={() => void hire(entry.lead.id)}
                      accessibilityLabel={`Hire ${name}`}
                      testID="quote-hire"
                    >
                      {`Hire ${name}`}
                    </Button>
                  ) : null}
                </View>
              </View>
            </Card>
          );
        })
      )}
      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.danger }}
          testID="quotes-problem"
        >
          {problem}
        </Text>
      )}
    </View>
  );
}

/* ---------------------------------------------------------------- the rest */

/** "Broadcast updates" — one line to every business still on the request. */
function BroadcastPanel({
  projectId,
  updates,
  onSent,
}: {
  readonly projectId: string;
  readonly updates: readonly ProjectUpdate[];
  readonly onSent: () => Promise<void>;
}): React.JSX.Element {
  const theme = useTheme();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const send = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await broadcastUpdate(projectId, message.trim());
      setMessage('');
      await onSent();
    } catch (caught) {
      const refusal = refusalOf(caught, 'That update could not be sent.');
      setProblem(serviceRefusalSentence(refusal.code, refusal.message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }} testID="broadcast-panel">
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Send an update</Text>
      {updates.map((update) => (
        <Card key={update.id} variant="glass" padding={theme.space[2]} testID="project-update">
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
            {instantDateLabel(update.createdAt)}
          </Text>
          <Text style={theme.type.bodySm}>{update.body}</Text>
        </Card>
      ))}
      <Input
        label="Update"
        hint="Goes to every business still on the request, in each conversation."
        value={message}
        onChangeText={setMessage}
        multiline
        maxLength={2000}
        {...(problem === null ? {} : { error: problem })}
        testID="broadcast-message"
      />
      <Button
        variant="secondary"
        loading={busy}
        disabled={message.trim().length === 0}
        onPress={() => void send()}
        testID="broadcast-send"
      >
        Send update
      </Button>
    </View>
  );
}

/** Close (done, hired or not) and withdraw — whichever the lifecycle still allows. */
function FinishPanel({
  projectId,
  canClose,
  canCancel,
  onClosed,
  onCancelled,
}: {
  readonly projectId: string;
  readonly canClose: boolean;
  readonly canCancel: boolean;
  readonly onClosed: () => Promise<void>;
  readonly onCancelled: () => Promise<void>;
}): React.JSX.Element {
  const theme = useTheme();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'close' | 'cancel' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (which: 'close' | 'cancel'): Promise<void> => {
    setBusy(which);
    setProblem(null);
    try {
      if (which === 'close') {
        await closeProject(projectId, note);
        await onClosed();
      } else {
        await cancelProject(projectId);
        await onCancelled();
      }
    } catch (caught) {
      const refusal = refusalOf(
        caught,
        which === 'close'
          ? 'That request could not be closed.'
          : 'That request could not be withdrawn.',
      );
      setProblem(serviceRefusalSentence(refusal.code, refusal.message));
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }} testID="finish-panel">
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Close or withdraw</Text>
      {canClose ? (
        <>
          <Input
            label="Closing note (optional)"
            hint="Told to every business still on the request."
            value={note}
            onChangeText={setNote}
            maxLength={500}
            testID="project-close-note"
          />
          <Button
            variant="secondary"
            loading={busy === 'close'}
            disabled={busy !== null}
            onPress={() => void run('close')}
            testID="project-close"
          >
            Close request
          </Button>
        </>
      ) : null}
      {canCancel ? (
        confirming ? (
          <View style={{ gap: theme.space[2] }}>
            <Text style={theme.type.bodySm} testID="project-cancel-confirm-text">
              Withdrawing tells every business you no longer need the job done.
            </Text>
            <Button
              variant="danger"
              loading={busy === 'cancel'}
              onPress={() => void run('cancel')}
              testID="project-cancel-confirm"
            >
              Withdraw request
            </Button>
            <Button variant="ghost" onPress={() => setConfirming(false)}>
              Keep it
            </Button>
          </View>
        ) : (
          <Button
            variant="ghost"
            disabled={busy !== null}
            onPress={() => setConfirming(true)}
            testID="project-cancel"
          >
            Withdraw request
          </Button>
        )
      ) : null}
      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.danger }}
          testID="finish-problem"
        >
          {problem}
        </Text>
      )}
    </View>
  );
}
