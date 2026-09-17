/**
 * Answering a second-factor challenge (`AUTH-4`).
 *
 * ## This screen exists because the login response has no tokens in it
 *
 * `POST /auth/login` answered with an `MfaChallengeResponse` — an `mfaToken`,
 * an expiry, the methods this account can answer with, and nothing else. That
 * is the mechanism, not a convention: there is no session to skip past, so a
 * client cannot accidentally let somebody in by ignoring a flag.
 *
 * The token is carried in the route's params rather than stored. It is
 * single-use, short-lived, and grants nothing on its own — "presenting it
 * without a valid factor produces another refusal, and it dies on first use
 * either way" — so the keychain would be the wrong place for it, and a stale
 * copy there would be a confusing failure on the next launch.
 *
 * ## `methods` is what the account can actually answer with
 *
 * Which is why the recovery-code field appears only when `recovery` is among
 * them. `MfaChallengeResponseSchema` is deliberate about what it does *not*
 * say: never which passkeys, because that would name the user's devices to
 * whoever holds the password.
 *
 * ## Passkeys are not answered here
 *
 * `POST /auth/mfa/passkey/verify` needs a WebAuthn assertion, which on a phone
 * means the platform authenticator through a native passkey API.
 * `expo-local-authentication` is a *biometric prompt*, not a WebAuthn
 * authenticator — using it would produce a "yes, a human is here" with no
 * credential to send, and the server would have nothing to verify. So a
 * passkey-only account is told to use the web for now. Recorded in PRD §12,
 * alongside P28's note that the enrolment screens are also outstanding.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Button, Input, Tabs, useTheme } from '@jeiger/ui-native';

import { Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { verifyMfa } from '@/lib/api/identity';
import { resetEntitlements } from '@/lib/can';
import { adoptSession } from '@/lib/session/session-store';
import { returnPath } from '@/lib/return-path';

/**
 * The two typed factors, as `MfaVerifyRequest.method` spells them.
 *
 * The same three names `MFA_FACTOR_TYPES` uses — `totp`, `passkey`,
 * `recovery_code` — so the challenge's `methods` list and the verify request's
 * `method` are one vocabulary. Inventing a shorter `recovery` here would be a
 * 400 that reads like a wrong code.
 */
type Factor = 'totp' | 'recovery_code';

export default function MfaScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ mfaToken?: string; methods?: string; next?: string }>();
  const [factor, setFactor] = useState<Factor>('totp');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mfaToken = params.mfaToken ?? '';
  const methods = (params.methods ?? '').split(',').filter((method) => method.length > 0);
  const hasRecovery = methods.includes('recovery_code');
  const onlyPasskey = methods.length > 0 && methods.every((method) => method === 'passkey');

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);

    try {
      const result = await verifyMfa({ mfaToken, code: code.trim(), method: factor });

      // Unreachable in practice — a verified factor answers with a session —
      // but the union has two members and silently ignoring the other one
      // would be a sign-in that appears to succeed and does nothing.
      if ('mfaRequired' in result) {
        setError('That factor was accepted but another is still required.');
        return;
      }

      resetEntitlements();
      await adoptSession(result);
      router.replace(returnPath(params.next) as never);
    } catch (caught) {
      setError(describeError(caught));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  if (mfaToken === '') {
    // Reached by a back-navigation onto a spent challenge, or a deep link.
    // Sending the user back to sign in is the only honest answer: the pending
    // login server-side is gone.
    return (
      <Screen scroll insetBottom testID="mfa-screen">
        <ScreenHeader title="That sign-in expired" subtitle="Start again." />
        <View style={{ paddingHorizontal: theme.space[4] }}>
          <Button fullWidth onPress={() => router.replace('/(auth)/login')}>
            Back to sign in
          </Button>
        </View>
      </Screen>
    );
  }

  return (
    <Screen scroll insetBottom testID="mfa-screen">
      <ScreenHeader
        title="Two-step verification"
        subtitle="Enter the code from your authenticator app."
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {onlyPasskey ? (
          <Text style={{ ...theme.type.body, color: theme.colors.foregroundMuted }}>
            This account signs in with a passkey. Use jeiger.app on this device for now.
          </Text>
        ) : (
          <>
            {hasRecovery ? (
              <Tabs
                label="Verification method"
                variant="segmented"
                items={[
                  { id: 'totp', label: 'Authenticator' },
                  { id: 'recovery_code', label: 'Recovery code' },
                ]}
                value={factor}
                onChange={(id) => {
                  setFactor(id);
                  setCode('');
                }}
                testID="mfa-factor"
              />
            ) : null}

            <Input
              label={factor === 'totp' ? 'Six-digit code' : 'Recovery code'}
              value={code}
              onChangeText={setCode}
              keyboardType={factor === 'totp' ? 'number-pad' : 'default'}
              autoCapitalize="none"
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              mono
              testID="mfa-code"
            />

            {error === null ? null : (
              <Text
                accessibilityLiveRegion="polite"
                style={{ ...theme.type.bodySm, color: theme.colors.stateExpired }}
                testID="mfa-error"
              >
                {error}
              </Text>
            )}

            <Button fullWidth loading={busy} onPress={() => void submit()} testID="mfa-submit">
              Verify
            </Button>
          </>
        )}
      </View>
    </Screen>
  );
}
