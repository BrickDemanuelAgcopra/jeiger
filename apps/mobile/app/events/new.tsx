/**
 * Start an event — the kind and a title (`EVT-1`, `EVT-3`, `HOME-4`).
 *
 * P34 left a placeholder here that showed a product-card draft and said the
 * form "is set on jeiger.com", with a header saying P56 would replace the body
 * and keep the route. This is that replacement.
 *
 * ## Why this screen is two fields
 *
 * The rest of the form cannot be asked yet. The schemes a cost share may take
 * are resolved **per event** (`GET /events/:id/cost-share/schemes` runs `can()`
 * against this organizer and this kind), and the participants are child rows of
 * an event. So `POST /events` makes the draft from the least that is needed,
 * and every other section saves itself against the event that now exists —
 * CLAUDE.md, "Server-backed forms over per-entity rules". A phone that gathered
 * the whole form first would have to guess both.
 *
 * ## A product-card draft carries its own answers
 *
 * When `draftId` is present, the kind, the venue, the Themes, the category and
 * the currency were decided by the *server* when the card was tapped — whether
 * the product's business is venue-capable, which category the theme narrows to.
 * So the kind is fixed and shown rather than asked, and `POST /events` converts
 * the draft rather than being handed the pieces back.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  zonedLocalToIso,
  type EventDraft,
  type EventType,
  type LocalDateTime,
} from '@jeiger/contracts';
import { Badge, Button, GlassSurface, Input, Radio, useTheme } from '@jeiger/ui-native';

import { DateTimeField } from '@/components/forms/DateTimeField';
import { Screen, ScreenHeader } from '@/components/Screen';
import { ApiError } from '@/lib/api/client';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';
import {
  createEvent,
  eventDraft,
  formRules,
  participants,
  patchEvent,
  schemes,
  setCostShare,
} from '@/lib/api/events';

/** TASK-259: who pays a Date, and the scheme each answer asks for. */
const DATE_PAYERS = [
  { value: 'split', label: 'Split it evenly', hint: 'Each of you pays half.' },
  { value: 'host', label: "I'll pay", hint: 'You pay for both of you.' },
  {
    value: 'game',
    label: 'Let the game decide',
    hint: 'Best of three Rock-Paper-Scissors; the loser pays for both.',
  },
  { value: 'later', label: 'Decide on the next step', hint: 'Set the exact shares after.' },
] as const;
type DatePayer = (typeof DATE_PAYERS)[number]['value'];
const PAYER_SCHEMES = {
  split: 'FIFTY_FIFTY',
  host: 'ORGANIZER_ALL',
  game: 'RPS_CHALLENGE',
} as const;

/** The phone's own zone, which the Meetup's start is read in. */
function deviceZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

const KINDS: readonly { value: EventType; label: string; hint: string }[] = [
  { value: 'meetup', label: 'Meetup', hint: 'A group event anybody invited can join' },
  { value: 'date', label: 'Date Event', hint: 'One invitee, with a cost share' },
];

export default function NewEventScreen() {
  const theme = useTheme();
  const { draftId } = useLocalSearchParams<{ draftId?: string }>();

  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [type, setType] = useState<EventType>('meetup');
  const [title, setTitle] = useState('');
  const [titleMax, setTitleMax] = useState<number | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // TASK-258 · `EVT-24`: a Meetup from a card asks its start, length and description too.
  const [when, setWhen] = useState<LocalDateTime | null>(null);
  const [duration, setDuration] = useState('120');
  const [description, setDescription] = useState('');
  const meetupScreen = draft?.type === 'meetup';
  // TASK-259 · `EVT-24`: a Date from a card asks the same, plus who pays.
  const dateScreen = draft?.type === 'date';
  const detailScreen = meetupScreen || dateScreen;
  const [payer, setPayer] = useState<DatePayer>('split');

  useEffect(() => {
    void (async () => {
      // The limits the form states come from `config` for this caller, never
      // from a constant here (PDD §21).
      const rules = await formRules().catch(() => null);
      if (rules !== null) setTitleMax(rules.titleMaxLength);
    })();
  }, []);

  useEffect(() => {
    if (draftId === undefined) return;
    void (async () => {
      const found = await eventDraft(draftId).catch(() => null);
      if (found === null) return;
      setDraft(found);
      setType(found.type);
    })();
  }, [draftId]);

  const create = useCallback(async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    setFieldErrors({});
    const zone = deviceZone();
    let startsAt: string | undefined;
    const minutes = Number(duration);
    if (detailScreen) {
      startsAt = when === null ? undefined : zonedLocalToIso(when, zone);
      const problems: Record<string, string> = {};
      if (startsAt === undefined) problems['startsAt'] = 'Pick a date and a start time.';
      if (!Number.isInteger(minutes) || minutes < 15) {
        problems['durationMin'] = 'Give a whole number of minutes, 15 or more.';
      }
      if (Object.keys(problems).length > 0) {
        setFieldErrors(problems);
        setBusy(false);
        return;
      }
    }
    try {
      const created = await createEvent({
        type,
        title: title.trim(),
        ...(draftId === undefined ? {} : { draftId }),
      });
      if (detailScreen && startsAt !== undefined) {
        await patchEvent(created.id, {
          startsAt,
          durationMin: minutes,
          timezone: zone,
          ...(description.trim().length === 0 ? {} : { description: description.trim() }),
        });
      }
      if (dateScreen && payer !== 'later') {
        const scheme = PAYER_SCHEMES[payer];
        const [offered, people] = await Promise.all([
          schemes(created.id),
          participants(created.id),
        ]);
        if (people.length > 0 && offered.some((option) => option.code === scheme)) {
          await setCostShare(created.id, { eventType: 'date', scheme });
        }
      }
      // Replace rather than push: going "back" to a create screen that has
      // already created something would make a second event.
      router.replace(`/events/${encodeURIComponent(created.id)}/edit`);
    } catch (caught) {
      if (caught instanceof ApiError) setFieldErrors(fieldErrorsOf(caught));
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [dateScreen, description, detailScreen, draftId, duration, payer, title, type, when]);

  return (
    <Screen scroll insetBottom testID="new-event-screen">
      <ScreenHeader
        title={
          meetupScreen
            ? 'Create a Meetup'
            : dateScreen
              ? 'Set up a date'
              : draft === null
                ? 'New event'
                : 'New event from a product'
        }
        subtitle={
          meetupScreen
            ? 'What it is, when it happens; people and the venue come next'
            : dateScreen
              ? 'Two people, one plan; only the two of you see it'
              : 'Name it, and the rest comes next'
        }
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {failure === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            testID="new-event-error"
            style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          >
            {failure}
          </Text>
        )}

        {draft === null ? (
          <Radio<EventType>
            label="What kind of event?"
            options={KINDS.map((kind) => ({
              value: kind.value,
              label: kind.label,
              description: kind.hint,
            }))}
            value={type}
            onChange={setType}
            testID="new-event-type"
          />
        ) : (
          <GlassSurface testID="draft-summary">
            <View style={{ gap: theme.space[2] }}>
              <Badge tone="ember" size="sm">
                {draft.type === 'date' ? 'Date Event' : 'Meetup'}
              </Badge>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {draft.venueBusinessId === null
                  ? 'The product’s business does not host events, so no venue carried over.'
                  : 'The venue and the Theme carried over from the product.'}
              </Text>
            </View>
          </GlassSurface>
        )}

        <Input
          label={meetupScreen ? 'Meetup name' : dateScreen ? 'The plan' : 'Title'}
          placeholder={meetupScreen ? 'Saturday morning coffee walk' : 'Dinner at the Anchor'}
          value={title}
          onChangeText={setTitle}
          maxLength={titleMax ?? undefined}
          error={fieldErrors['title']}
          hint={titleMax === null ? undefined : `Up to ${String(titleMax)} characters`}
          testID="new-event-title"
        />

        {detailScreen ? (
          <>
            <DateTimeField
              label="Starts"
              value={when}
              zone={deviceZone()}
              onChange={setWhen}
              error={fieldErrors['startsAt']}
              testID="new-meetup-when"
            />
            <Input
              label="Runs for (minutes)"
              value={duration}
              onChangeText={setDuration}
              keyboardType="number-pad"
              error={fieldErrors['durationMin']}
              testID="new-meetup-duration"
            />
            <Input
              label={dateScreen ? 'A note to them' : 'What will you do?'}
              value={description}
              onChangeText={setDescription}
              multiline
              maxLength={4000}
              error={fieldErrors['description']}
              testID="new-meetup-description"
            />
          </>
        ) : null}

        {dateScreen ? (
          <>
            <Radio<DatePayer>
              label="Who pays"
              options={DATE_PAYERS.map((option) => ({
                value: option.value,
                label: option.label,
                description: option.hint,
              }))}
              value={payer}
              onChange={setPayer}
              testID="new-date-payer"
            />
            <GlassSurface testID="new-date-safety">
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                Meet somewhere public for a first date. Once it is confirmed, Share Date sends its
                time, place and who you are meeting to someone you trust.
              </Text>
            </GlassSurface>
          </>
        ) : null}

        <Button
          fullWidth
          onPress={() => void create()}
          loading={busy}
          disabled={busy || title.trim().length === 0}
          testID="new-event-submit"
        >
          {meetupScreen ? 'Create the Meetup' : dateScreen ? 'Set up the date' : 'Continue'}
        </Button>
      </View>
    </Screen>
  );
}
