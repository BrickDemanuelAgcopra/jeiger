/**
 * A party's place in line, as both doors draw it (P94e): the signed-in
 * `/waitlist/:id` and the texted `/waitlist/status?t=` link. One component, so
 * the two cannot describe the same party differently; `onLeave` is the only
 * thing that differs, because one leaves with the session and the other with
 * the token.
 *
 * The number shown while waiting is the **live** estimate from the current
 * place in line, not the quote given at joining — a screen that showed the old
 * quote as the line moved would be stale on purpose.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import { isActiveWaitlistStatus, type WaitlistParty } from '@jeiger/contracts';
import { Badge, Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { WAITLIST_GONE, WAITLIST_STATUS_LABEL } from '@/lib/reservation-copy';

/** How often an open status screen re-reads the line — the web's interval (q540). */
export const WAITLIST_POLL_MS = 20_000;

export function LiveStatus({
  party,
  onLeave,
}: {
  readonly party: WaitlistParty;
  /** Leave the line; answers the API's refusal as a sentence, or nothing. */
  readonly onLeave: () => Promise<string | null>;
}): React.JSX.Element {
  const theme = useTheme();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const leave = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const refused = await onLeave();
      if (refused !== null) setProblem(refused);
      else setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  const status = (
    <View style={{ flexDirection: 'row' }}>
      <Badge size="sm" testID="waitlist-status-label">
        {WAITLIST_STATUS_LABEL[party.status]}
      </Badge>
    </View>
  );

  if (!isActiveWaitlistStatus(party.status)) {
    return (
      <GlassSurface testID="waitlist-gone">
        <View style={{ gap: theme.space[2] }}>
          {status}
          <Text style={theme.type.body}>{WAITLIST_GONE[party.status]}</Text>
        </View>
      </GlassSurface>
    );
  }

  const notified = party.status === 'notified';
  const facts = [
    party.position === null ? null : `Number ${String(party.position)}`,
    party.partiesAhead === null ? null : `${String(party.partiesAhead)} ahead of you`,
    party.estimatedWaitMinutes === null
      ? null
      : `roughly ${String(party.estimatedWaitMinutes)} min`,
  ].filter((fact): fact is string => fact !== null);

  return (
    <GlassSurface testID="waitlist-status">
      <View style={{ gap: theme.space[3] }}>
        {status}
        {notified ? (
          <View accessibilityLiveRegion="assertive" style={{ gap: theme.space[1] }}>
            <Text style={theme.type.h3} testID="waitlist-ready">
              Your table is ready
            </Text>
            <Text style={theme.type.bodySm}>
              Head to the host stand. If you are not there shortly, the table goes to the next
              party.
            </Text>
          </View>
        ) : (
          <View style={{ gap: theme.space[1] }}>
            <Text style={theme.type.h3} testID="waitlist-waiting">
              You are in the line
            </Text>
            {facts.length === 0 ? null : (
              <Text style={theme.type.bodySm} testID="waitlist-facts">
                {facts.join(' · ')}
              </Text>
            )}
          </View>
        )}

        {problem === null ? null : (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>
            {problem}
          </Text>
        )}
        {confirming ? (
          <View style={{ gap: theme.space[2] }}>
            <Text style={theme.type.bodySm}>
              Leave the line? Your place goes to the next party and cannot be given back.
            </Text>
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              <Button
                variant="danger"
                size="sm"
                loading={busy}
                onPress={() => void leave()}
                testID="waitlist-leave-confirm"
              >
                Leave the line
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onPress={() => setConfirming(false)}
                testID="waitlist-stay"
              >
                Stay in it
              </Button>
            </View>
          </View>
        ) : (
          <Button variant="secondary" onPress={() => setConfirming(true)} testID="waitlist-leave">
            Leave the line
          </Button>
        )}
      </View>
    </GlassSurface>
  );
}
