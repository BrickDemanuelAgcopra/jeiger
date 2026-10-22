/**
 * Approve, Reject or Counter-propose — one form, two ways in (`CS-4`, `CS-5`).
 *
 * ## One component, because it is one decision
 *
 * The invitation is reached from a mailed single-use link (`/i/:eventId?t=`,
 * where the token is the identity) and from inside the app
 * (`/events/:eventId/invitation`, where the session is). What differs is *who
 * the server believes is answering* and therefore which route is called — not
 * what the person is being asked. `mode` picks the route and the binding; every
 * control below is the same on both, which is the arrangement `apps/web`'s
 * `AnswerForm` uses and for the same reason: two copies would drift, and the
 * one that drifts is the one fewer people use.
 *
 * ## The form is described by the server
 *
 * `InvitationForm` says which actions are open and which counter fields this
 * scheme takes — `pctSteps` is `null` under the RPS Challenge, because the
 * loser pays and there is no share to propose. So the buttons and the fields
 * are drawn from `form`, never from a contracts default and never from a
 * `scheme === 'RPS_CHALLENGE'` branch written here.
 *
 * ## Nothing here decides whether an answer is allowed
 *
 * `readInvitationAnswer` (contracts) turns the controls into the wire shape and
 * converts a proposed time from the **event's** zone. The server applies every
 * rule again and refuses with `{field, code, message}`; `counterFieldErrors`
 * puts each message against the control it names. A refusal with no field is
 * shown once, at the top.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import {
  counterFieldErrors,
  counterTakesPct,
  eventZone,
  readInvitationAnswer,
  type InvitationAction,
  type InvitationAnswerResult,
  type InvitationView,
} from '@jeiger/contracts';
import { Badge, Button, GlassSurface, Select, useTheme } from '@jeiger/ui-native';

import { DateTimeField, localOf } from '@/components/forms/DateTimeField';
import { EntityPicker, type PickerOption } from '@/components/forms/EntityPicker';
import { ApiError } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';
import { venues } from '@/lib/api/discovery';
import { useIdempotencyKey } from '@/lib/api/idempotency';
import { answerByLink, answerMyInvitation } from '@/lib/api/invitations';

export type AnswerMode =
  /** Reached by the mailed link. The token is the identity and travels in the body. */
  | { readonly kind: 'link'; readonly token: string }
  /** Reached in-app. The session says who is answering. */
  | { readonly kind: 'app' };

export interface AnswerFormProps {
  readonly view: InvitationView;
  readonly mode: AnswerMode;
  readonly onAnswered: (result: InvitationAnswerResult) => void;
  readonly testID?: string;
}

export function AnswerForm({ view, mode, onAnswered, testID }: AnswerFormProps) {
  const theme = useTheme();
  const zone = eventZone(view.timezone);
  const keyFor = useIdempotencyKey();

  const [action, setAction] = useState<InvitationAction | null>(null);
  const [pct, setPct] = useState<string>('');
  const [when, setWhen] = useState(() => localOf(view.startsAt, zone));
  const [venue, setVenue] = useState<readonly PickerOption[]>(
    view.venue === null ? [] : [{ id: view.venue.id, label: view.venue.name }],
  );
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const showsPct = counterTakesPct(view.form);
  const steps = view.form.counter.pctSteps ?? [];

  const searchVenues = useCallback(async (term: string): Promise<readonly PickerOption[]> => {
    const page = await venues({ q: term });
    return page.items.map((business) => ({ id: business.id, label: business.name }));
  }, []);

  const submit = useCallback(
    async (chosen: InvitationAction) => {
      // One key per answer, held for this form: a retry of the same answer
      // replays, and changing the answer is a different decision.
      const key = keyFor(chosen);
      setBusy(true);
      setFailure(null);
      setFieldErrors({});

      const read = readInvitationAnswer(
        {
          action: chosen,
          pct: chosen === 'counter' && showsPct ? pct : undefined,
          date: chosen === 'counter' && view.form.counter.startsAt ? when?.date : undefined,
          time: chosen === 'counter' && view.form.counter.startsAt ? when?.time : undefined,
          venueId: chosen === 'counter' && view.form.counter.venueId ? venue[0]?.id : undefined,
        },
        zone,
      );

      if (!read.ok) {
        setBusy(false);
        setFieldErrors(
          Object.fromEntries(read.fieldErrors.map((entry) => [entry.path, entry.message])),
        );
        return;
      }

      try {
        const result =
          mode.kind === 'link'
            ? await answerByLink(view.eventId, {
                token: mode.token,
                participantId: view.participantId,
                answer: read.answer,
                idempotencyKey: key,
              })
            : await answerMyInvitation(view.eventId, read.answer, key);
        onAnswered(result);
      } catch (caught) {
        const placed =
          caught instanceof ApiError ? counterFieldErrors(caught.envelope.details) : undefined;
        if (placed !== undefined && placed.length > 0) {
          setFieldErrors(Object.fromEntries(placed.map((entry) => [entry.path, entry.message])));
        }
        setFailure(describeError(caught));
      } finally {
        setBusy(false);
      }
    },
    [keyFor, mode, onAnswered, pct, showsPct, venue, view, when, zone],
  );

  // Built during render rather than memoized: `pctSteps` is a fresh array on
  // every parse of the view, so a `useMemo` keyed on it would never hit.
  const pctOptions = steps.map((step) => ({ label: `${String(step)}%`, value: String(step) }));

  if (view.form.actions.length === 0) {
    return (
      <GlassSurface testID={testID}>
        <View style={{ gap: theme.space[2] }}>
          <Badge tone="neutral" size="sm">
            Closed
          </Badge>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            This invitation is no longer taking an answer. The organizer can tell you where the
            event stands.
          </Text>
        </View>
      </GlassSurface>
    );
  }

  return (
    <View style={{ gap: theme.space[4] }} testID={testID}>
      {failure === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          testID="answer-error"
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
        >
          {failure}
        </Text>
      )}

      {fieldErrors['action'] === undefined ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>
          {fieldErrors['action']}
        </Text>
      )}

      {action === 'counter' ? (
        <GlassSurface>
          <View style={{ gap: theme.space[4] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              Propose a change
            </Text>

            {showsPct ? (
              <View style={{ gap: theme.space[1] }}>
                <Select
                  label="Your share"
                  placeholder="Leave as it is"
                  hint={`Steps of ${steps.join(', ')}`}
                  options={pctOptions}
                  value={pct}
                  onChange={setPct}
                  testID="counter-pct"
                />
                {/* `Select` has no error slot — it opens a sheet rather than
                    holding a field — so the refusal sits under it. */}
                {fieldErrors['pct'] === undefined ? null : (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={{ ...theme.type.caption, color: theme.colors.danger }}
                  >
                    {fieldErrors['pct']}
                  </Text>
                )}
              </View>
            ) : null}

            {view.form.counter.startsAt ? (
              <DateTimeField
                label="A different time"
                value={when}
                zone={zone}
                onChange={setWhen}
                error={fieldErrors['startsAt']}
                testID="counter-when"
              />
            ) : null}

            {view.form.counter.venueId ? (
              <EntityPicker
                label="A different venue"
                placeholder="Search venues"
                selected={venue}
                max={1}
                onChange={setVenue}
                search={searchVenues}
                error={fieldErrors['venueId']}
                testID="counter-venue"
              />
            ) : null}

            {fieldErrors['counter'] === undefined ? null : (
              <Text
                accessibilityLiveRegion="polite"
                style={{ ...theme.type.caption, color: theme.colors.danger }}
              >
                {fieldErrors['counter']}
              </Text>
            )}

            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              <Button
                variant="secondary"
                onPress={() => setAction(null)}
                disabled={busy}
                testID="counter-cancel"
                style={{ flex: 1 }}
              >
                Back
              </Button>
              <Button
                onPress={() => void submit('counter')}
                loading={busy}
                disabled={busy}
                testID="counter-send"
                style={{ flex: 1 }}
              >
                Send proposal
              </Button>
            </View>
          </View>
        </GlassSurface>
      ) : (
        <View style={{ gap: theme.space[2] }}>
          {view.form.actions.includes('approve') ? (
            <Button
              fullWidth
              onPress={() => void submit('approve')}
              loading={busy}
              disabled={busy}
              testID="invitation-approve"
            >
              Approve
            </Button>
          ) : null}

          {view.form.actions.includes('counter') ? (
            <Button
              variant="secondary"
              fullWidth
              onPress={() => setAction('counter')}
              disabled={busy}
              testID="invitation-counter"
            >
              Counter-propose
            </Button>
          ) : null}

          {view.form.actions.includes('reject') ? (
            <Button
              variant="ghost"
              fullWidth
              onPress={() => void submit('reject')}
              disabled={busy}
              testID="invitation-reject"
            >
              Reject
            </Button>
          ) : null}
        </View>
      )}
    </View>
  );
}
