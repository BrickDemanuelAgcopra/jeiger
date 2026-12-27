/**
 * Create an account with an email address (`AUTH-1`).
 *
 * ## The password rule is the server's, and is not restated here
 *
 * `security.password_min_length` is a `config` row, and the registration rules
 * (`auth.registration_*`) are too — including which countries may register at
 * all. So this form does not check a length, and the refusal arrives as a 422
 * with `fieldErrors` naming `password`. A client-side minimum would be a second
 * copy of a number an administrator can change, and it would be *wrong* rather
 * than merely duplicated the day they raise it.
 *
 * What the form does do is attach each `fieldError` to its control, because a
 * single banner for "the password is too short and that email is taken" makes
 * the user guess which field to fix.
 *
 * ## Registration can be refused for a reason that is not the user's fault
 *
 * `RegistrationDenyReason` covers a country the platform is not open in yet.
 * That arrives as a 403 with the reason in `details`, and it is shown as the
 * server worded it — inventing "registration unavailable" would lose the
 * explanation.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import { Link, router } from 'expo-router';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { LiquidProducts } from '@/components/brand/LiquidProducts';
import { Screen, ScreenHeader } from '@/components/Screen';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';
import { register } from '@/lib/api/identity';
import { resetEntitlements } from '@/lib/can';
import { adoptSession } from '@/lib/session/session-store';

export default function RegisterScreen() {
  const theme = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setFields({});

    try {
      const result = await register({
        email: email.trim(),
        password,
        ...(displayName.trim() === '' ? {} : { displayName: displayName.trim() }),
      });

      // Registration can itself demand a second factor, if the brand's policy
      // requires one for this account type (`auth.business_2fa`). The union is
      // the same one login answers with, so the branch is too.
      if ('mfaRequired' in result) {
        router.push({
          pathname: '/(auth)/mfa',
          params: { mfaToken: result.mfaToken, methods: result.methods.join(',') },
        });
        return;
      }

      resetEntitlements();
      await adoptSession(result);
      // The code is in their inbox by now (TASK-306); the screen can be skipped.
      router.replace({ pathname: '/settings/email' as never, params: { first: '1' } });
    } catch (caught) {
      setError(describeError(caught));
      setFields(fieldErrorsOf(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen scroll insetBottom testID="register-screen">
      <LiquidProducts>
        <ScreenHeader title="Create an account" />

        <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
          <Input
            label="Email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            {...(fields['email'] === undefined ? {} : { error: fields['email'] })}
            testID="register-email"
          />
          <Input
            label="Password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="new-password"
            {...(fields['password'] === undefined ? {} : { error: fields['password'] })}
            testID="register-password"
          />
          <Input
            label="Display name"
            hint="Optional. You can change it later."
            value={displayName}
            onChangeText={setDisplayName}
            {...(fields['displayName'] === undefined ? {} : { error: fields['displayName'] })}
            testID="register-display-name"
          />

          {error === null ? null : (
            <Text
              accessibilityLiveRegion="polite"
              style={{ ...theme.type.bodySm, color: theme.colors.stateExpired }}
              testID="register-error"
            >
              {error}
            </Text>
          )}

          <Button fullWidth loading={busy} onPress={() => void submit()} testID="register-submit">
            Create account
          </Button>

          <Link href="/(auth)/login" style={{ ...theme.type.bodySm, color: theme.colors.brand }}>
            I already have an account
          </Link>
        </View>
      </LiquidProducts>
    </Screen>
  );
}
