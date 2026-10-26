/**
 * Sign in or register with a phone number (`AUTH-1`'s phone path, `AUTH-2`).
 *
 * Two steps in one screen, because they are one task and a second route would
 * put a back button between a user and the code they are holding in their other
 * hand.
 *
 * ## Every limit shown here comes from the server
 *
 * `OtpChallengeResponse` carries `attemptsRemaining`, `resendsRemaining` and
 * `resendAvailableInSeconds` — and `identity`'s own note says there are **five
 * OTP limits and they are not the same limit**: wrong guesses, copies of a
 * challenge, the gap between them, per number per hour and per IP per hour. The
 * last two *fail closed*. So this screen counts down to the server's number and
 * has none of its own: a client that timed its own thirty seconds would offer a
 * resend the API then refuses.
 *
 * ## The voice fallback is offered only when the server says it exists
 *
 * `voiceAvailable` is false when the Telnyx voice connection and caller id are
 * not deployed (TASK-111) — a deployment without voice is not forced to buy a
 * number to boot. A
 * button that is always there would fail on most deployments.
 *
 * ## CAPTCHA
 *
 * `POST /auth/phone/start` carries `@RequiresCaptcha('otp_start')`, and the
 * guard **fails closed**. When `security.captcha_provider` is `none` the token
 * is not required, which is the local and test posture; a deployment with a
 * provider configured needs one, and the native CAPTCHA widget is not built —
 * recorded in PRD §12. So the field is offered as a token the user cannot
 * produce, and the refusal is the server's own message.
 */

import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import type { OtpChallengeResponse } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { registerByPhone, resendPhoneOtp, startPhoneOtp } from '@/lib/api/identity';
import { resetEntitlements } from '@/lib/can';
import { adoptSession } from '@/lib/session/session-store';

export default function PhoneScreen() {
  const theme = useTheme();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<OtpChallengeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const start = async (): Promise<void> => {
    setBusy(true);
    setError(null);

    try {
      setChallenge(await startPhoneOtp({ phone: phone.trim() }));
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (): Promise<void> => {
    if (challenge === null) return;
    setBusy(true);
    setError(null);

    try {
      const result = await registerByPhone({
        challengeId: challenge.challengeId,
        code: code.trim(),
      });

      if ('mfaRequired' in result) {
        router.push({
          pathname: '/(auth)/mfa',
          params: { mfaToken: result.mfaToken, methods: result.methods.join(',') },
        });
        return;
      }

      resetEntitlements();
      await adoptSession(result);
      router.replace('/(tabs)');
    } catch (caught) {
      setError(describeError(caught));
      // The server decrements `attemptsRemaining`, so the next refusal will
      // carry the new number. Clearing the box is the affordance: a wrong code
      // left in place invites the same submit again.
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  const resend = async (): Promise<void> => {
    if (challenge === null) return;
    setBusy(true);
    setError(null);

    try {
      setChallenge(await resendPhoneOtp({ challengeId: challenge.challengeId }));
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen scroll insetBottom testID="phone-screen">
      <ScreenHeader
        title={challenge === null ? 'Your phone number' : 'Enter the code'}
        subtitle={
          challenge === null
            ? 'We will text you a six-digit code.'
            : `Sent to ${phone.trim()} by ${challenge.channel === 'voice' ? 'call' : 'text'}.`
        }
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {challenge === null ? (
          <>
            <Input
              label="Phone number"
              hint="Include the country code, e.g. +44 7700 900000."
              value={phone}
              onChangeText={setPhone}
              keyboardType="phone-pad"
              autoComplete="tel"
              textContentType="telephoneNumber"
              mono
              testID="phone-number"
            />
            <Button fullWidth loading={busy} onPress={() => void start()} testID="phone-send">
              Send code
            </Button>
          </>
        ) : (
          <>
            <Input
              label="Six-digit code"
              value={code}
              onChangeText={setCode}
              keyboardType="number-pad"
              // iOS and Android both offer the code from the SMS above the
              // keyboard when this is set, which is the difference between one
              // tap and switching apps to read it.
              autoComplete="sms-otp"
              textContentType="oneTimeCode"
              mono
              testID="phone-code"
            />

            <Countdown key={challenge.challengeId} challenge={challenge} />

            <Button fullWidth loading={busy} onPress={() => void verify()} testID="phone-verify">
              Continue
            </Button>

            <Button
              variant="secondary"
              fullWidth
              disabled={busy || challenge.resendsRemaining === 0}
              onPress={() => void resend()}
              testID="phone-resend"
            >
              {challenge.resendsRemaining === 0
                ? 'No resends left'
                : `Resend (${String(challenge.resendsRemaining)} left)`}
            </Button>

            {challenge.voiceAvailable ? (
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                Not arriving? Resending switches to a phone call.
              </Text>
            ) : null}
          </>
        )}

        {error === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.stateExpired }}
            testID="phone-error"
          >
            {error}
          </Text>
        )}
      </View>
    </Screen>
  );
}

/**
 * The server's own countdown.
 *
 * Ticks locally from `resendAvailableInSeconds` rather than computing an
 * interval of its own: the *start* is the server's, so a phone whose clock is
 * wrong still counts the right duration, and a refusal that arrives anyway
 * carries a fresh number.
 */
function Countdown({ challenge }: { challenge: OtpChallengeResponse }) {
  const theme = useTheme();
  /*
   * Keyed by the challenge rather than synchronised by an effect.
   *
   * The caller gives this component a `key` of the challenge id, so a resend
   * remounts it and the initial value is always the server's latest. That is
   * what `no-deriving-state-in-effects` asks for, and it also removes the frame
   * in which the previous countdown was still showing.
   */
  const [seconds, setSeconds] = useState(challenge.resendAvailableInSeconds);

  useEffect(() => {
    if (seconds <= 0) return undefined;
    const timer = setTimeout(() => setSeconds((value) => value - 1), 1_000);
    return () => clearTimeout(timer);
  }, [seconds]);

  if (seconds <= 0) return null;

  return (
    <Text style={{ ...theme.type.mono, color: theme.colors.foregroundMuted }}>
      You can ask for another in {String(seconds)}s
    </Text>
  );
}
