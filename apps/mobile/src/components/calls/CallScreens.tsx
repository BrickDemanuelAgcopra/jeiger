/**
 * The incoming sheet and the call screen (`SOC-3`; TASK-104d — the web's
 * `IncomingCallSheet`, `CallScreen` and `ReportForm`, drawn natively).
 *
 * Both are drawn from the state `callReducer` decided; neither decides
 * anything. What the ended screen says is `callOutcomeOf` from this side, the
 * history's rule, so a call reads the same on the screen and in the list.
 */

import { useState } from 'react';
import { Modal, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  callOutcomeOf,
  formatCallDuration,
  type Call,
  type CallEvent,
  type CallProblem,
  type CallState,
} from '@jeiger/contracts';
import { Button, Icon, Input, Select, Sheet, useTheme } from '@jeiger/ui-native';

import type { CallReportReason } from '@/lib/api/calls';
import { CALL_COPY, CALL_ENDED_COPY, CALL_REFUSAL_COPY, SOMEONE } from '@/lib/call-copy';

import { JitsiRoomView } from './JitsiRoomView';

/* ------------------------------------------------------------------ sheet */

export function IncomingCallSheet({
  call,
  callerName,
  pending,
  problem,
  onAccept,
  onDecline,
}: {
  readonly call: Call;
  readonly callerName: string | null;
  readonly pending: boolean;
  readonly problem: CallProblem | null;
  readonly onAccept: () => void;
  readonly onDecline: () => void;
}) {
  const theme = useTheme();
  const name = callerName ?? SOMEONE;
  return (
    // No `onClose`: neither the scrim nor Android's back button declines a call.
    <Sheet
      open
      centered
      title={CALL_COPY.incoming.title[call.media]}
      description={CALL_COPY.incoming.from(name)}
      testID="incoming-call"
      // The two buttons themselves: `Sheet` lays its footer out as a row. A
      // wrapper with flexing children collapsed it on a device until both
      // buttons overlapped and a tap on Decline answered the call.
      footer={
        <>
          <Button
            variant="danger"
            disabled={pending}
            iconLeft={<Icon name="phone-off" size={18} color={theme.colors.dangerForeground} />}
            onPress={onDecline}
            testID="incoming-call-decline"
          >
            {CALL_COPY.incoming.decline}
          </Button>
          <Button
            loading={pending}
            disabled={pending}
            iconLeft={
              <Icon
                name={call.media === 'video' ? 'video' : 'phone'}
                size={18}
                color={theme.colors.brandForeground}
              />
            }
            onPress={onAccept}
            testID="incoming-call-accept"
          >
            {CALL_COPY.incoming.accept}
          </Button>
        </>
      }
    >
      {problem === null ? null : <Problem problem={problem} testID="incoming-call-problem" />}
    </Sheet>
  );
}

/* ----------------------------------------------------------------- screen */

type HeldState = Extract<CallState, { phase: 'outgoing' | 'active' | 'ended' }>;

/** A clock time in the device's own zone and language. */
function clockTime(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  );
}

/** The status line under the title: ringing, connecting, connected, or how it ended. */
export function callStatusOf(state: HeldState): string {
  const name = state.counterpartName ?? SOMEONE;
  if (state.phase === 'outgoing') return CALL_COPY.screen.ringing;
  if (state.phase === 'active') {
    if (state.facts.counterpartLeft) return CALL_COPY.screen.counterpartLeft(name);
    return state.facts.joinedAtMs === null
      ? CALL_COPY.screen.connecting
      : CALL_COPY.screen.connected;
  }
  const outcome = callOutcomeOf(state.call, state.role);
  if (outcome === 'answered' && state.call.durationSeconds !== null) {
    return CALL_COPY.screen.answeredFor(formatCallDuration(state.call.durationSeconds));
  }
  return CALL_ENDED_COPY[outcome](name);
}

export function CallScreen({
  state,
  pending,
  problem,
  reportReasons,
  onHangUp,
  onReport,
  onClose,
  onRoom,
  onRoomLeft,
  onRoomFailed,
}: {
  readonly state: HeldState;
  readonly pending: boolean;
  readonly problem: CallProblem | null;
  readonly reportReasons: readonly CallReportReason[];
  readonly onHangUp: () => void;
  readonly onReport: (reason: string, note: string) => Promise<boolean>;
  readonly onClose: () => void;
  readonly onRoom: (event: CallEvent) => void;
  readonly onRoomLeft: () => void;
  readonly onRoomFailed: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState(false);
  const { call } = state;
  const name = state.counterpartName ?? SOMEONE;
  const title = CALL_COPY.screen.with[call.media](name);

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="fullScreen"
      statusBarTranslucent
      // Android's back button: closes an ended call's screen, never a live one.
      onRequestClose={state.phase === 'ended' ? onClose : () => undefined}
    >
      <View
        accessibilityViewIsModal
        testID="call-screen"
        style={{
          flex: 1,
          backgroundColor: theme.colors.canvas,
          paddingTop: insets.top + theme.space[4],
          paddingBottom: insets.bottom + theme.space[4],
          paddingHorizontal: theme.space[4],
          gap: theme.space[4],
        }}
      >
        <View style={{ gap: theme.space[1] }}>
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.h3, color: theme.colors.foreground }}
          >
            {title}
          </Text>
          <Text
            accessibilityLiveRegion="polite"
            testID="call-status"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          >
            {callStatusOf(state)}
          </Text>
          {state.phase === 'active' && call.endsBy !== null ? (
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              {CALL_COPY.screen.endsAt(clockTime(call.endsBy))}
            </Text>
          ) : null}
        </View>

        <View
          style={{
            flex: 1,
            overflow: 'hidden',
            borderRadius: theme.radius.card,
            backgroundColor: theme.colors.surfaceSunken,
          }}
        >
          {state.phase === 'active' ? (
            <JitsiRoomView
              session={state.session}
              onJoined={(atMs) => {
                onRoom({ type: 'joined', atMs });
              }}
              onPeerToPeer={(on) => {
                onRoom({ type: 'peer_to_peer', on });
              }}
              onCounterpartLeft={() => {
                onRoom({ type: 'counterpart_left' });
              }}
              onLeft={onRoomLeft}
              onFailed={onRoomFailed}
            />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <Icon
                name={call.media === 'video' ? 'video' : 'phone'}
                size={48}
                color={theme.colors.foregroundMuted}
              />
            </View>
          )}
        </View>

        {problem === null ? null : <Problem problem={problem} testID="call-problem" />}
        {reported ? (
          <Text
            accessibilityLiveRegion="polite"
            testID="call-reported"
            style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
          >
            {CALL_COPY.report.done}
          </Text>
        ) : null}

        {reporting ? (
          <CallReportForm
            reasons={reportReasons}
            pending={pending}
            onCancel={() => {
              setReporting(false);
            }}
            onSubmit={async (reason, note) => {
              if (await onReport(reason, note)) {
                setReporting(false);
                setReported(true);
              }
            }}
          />
        ) : null}

        <View style={{ flexDirection: 'row', gap: theme.space[3] }}>
          {reporting || reported ? null : (
            <View style={{ flex: 1 }}>
              <Button
                variant="secondary"
                fullWidth
                disabled={pending}
                onPress={() => {
                  setReporting(true);
                }}
                testID="call-report"
              >
                {CALL_COPY.screen.report}
              </Button>
            </View>
          )}
          <View style={{ flex: 1 }}>
            {state.phase === 'ended' ? (
              <Button fullWidth onPress={onClose} testID="call-close">
                {CALL_COPY.screen.close}
              </Button>
            ) : (
              <Button
                variant="danger"
                fullWidth
                disabled={pending}
                iconLeft={<Icon name="phone-off" size={18} color={theme.colors.dangerForeground} />}
                onPress={onHangUp}
                testID="call-hang-up"
              >
                {state.phase === 'outgoing' ? CALL_COPY.screen.cancel : CALL_COPY.screen.hangUp}
              </Button>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

function Problem({ problem, testID }: { readonly problem: CallProblem; readonly testID: string }) {
  const theme = useTheme();
  return (
    <Text
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID={testID}
      style={{ ...theme.type.bodySm, color: theme.colors.danger }}
    >
      {CALL_REFUSAL_COPY[problem]}
    </Text>
  );
}

/* ----------------------------------------------------------------- report */

/**
 * Report the call. The catalogue for `call` may be empty (it ships empty, like
 * every reason table), in which case the reason is `other` and the note is
 * what a moderator acts on, so it is required.
 */
export function CallReportForm({
  reasons,
  pending,
  onCancel,
  onSubmit,
}: {
  readonly reasons: readonly CallReportReason[];
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (reason: string, note: string) => Promise<void>;
}) {
  const theme = useTheme();
  const [chosen, setChosen] = useState<string | null>(null);
  const [note, setNote] = useState('');
  // The first reason until one is chosen — the catalogue may arrive after the form opens.
  const reason = chosen ?? reasons[0]?.key ?? 'other';
  const noteRequired =
    reasons.length === 0 || reasons.find((entry) => entry.key === reason)?.requiresNote === true;

  return (
    <View
      accessibilityLabel={CALL_COPY.report.heading}
      testID="call-report-form"
      style={{
        gap: theme.space[3],
        padding: theme.space[4],
        borderRadius: theme.radius.card,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
        {CALL_COPY.report.heading}
      </Text>
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
        {CALL_COPY.report.explain}
      </Text>
      {reasons.length === 0 ? null : (
        <Select
          label={CALL_COPY.report.reason}
          options={reasons.map((entry) => ({ value: entry.key, label: entry.label }))}
          value={reason}
          onChange={setChosen}
          testID="call-report-reason"
        />
      )}
      <Input
        label={noteRequired ? CALL_COPY.report.noteRequired : CALL_COPY.report.note}
        value={note}
        onChangeText={setNote}
        multiline
        numberOfLines={3}
        maxLength={2_000}
        testID="call-report-note"
      />
      <View style={{ flexDirection: 'row', gap: theme.space[3] }}>
        <Button
          variant="danger"
          loading={pending}
          disabled={pending || (noteRequired && note.trim() === '')}
          onPress={() => void onSubmit(reason, note)}
          testID="call-report-send"
        >
          {CALL_COPY.report.submit}
        </Button>
        <Button variant="ghost" onPress={onCancel}>
          {CALL_COPY.report.cancel}
        </Button>
      </View>
    </View>
  );
}
