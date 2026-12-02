/**
 * Sign in — email, phone, or a social provider (`AUTH-1`, `AUTH-2`, `AUTH-4`).
 *
 * ## The MFA branch is the shape of the response, not a flag
 *
 * `POST /auth/login` answers with a session **or** a challenge, and
 * `LoginResultSchema` is a union discriminated on `mfaRequired`. So this screen
 * branches on the *result* rather than checking a "needs2fa" boolean: a
 * challenge carries no tokens at all, which is what makes 2FA impossible for a
 * client to skip by mistake (`mfa.ts`'s own header).
 *
 * ## The social buttons are server-driven
 *
 * `GET /auth/oauth/providers` says which providers this deployment actually
 * has credentials for. A provider whose secret is not deployed resolves
 * **disabled** rather than broken (`AUTH-2`), so a hard-coded row of three
 * logos would offer at least one button that fails — and the failure would look
 * like the user's fault.
 *
 * ## Why the error is the server's words
 *
 * `ApiError.message` is the envelope's message, and the envelope is what the
 * API decided to say. A client that substituted "Invalid credentials" would
 * lose "this account is locked", "verify your email first" and the throttle's
 * retry-after — three different problems with three different next steps.
 */

import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Link, router, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { makeRedirectUri } from 'expo-auth-session';
import type { OauthProvider } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { BrandHero, BrandMark, useStorefront } from '@/components/brand/Storefront';
import { Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { forBusinessUrl, openOnSite } from '@/lib/for-business';
import { completeOauth, login, oauthProviders, startOauth } from '@/lib/api/identity';
import { resetEntitlements } from '@/lib/can';
import { returnPath } from '@/lib/return-path';
import { adoptSession } from '@/lib/session/session-store';

export default function LoginScreen() {
  const storefront = useStorefront();
  const theme = useTheme();
  // Where to go once signed in — a screen a link opened on a signed-out phone
  // (`/play/:gameId`) sends the visitor here with its own path. Checked
  // against the deep-link allow-list; anything else is the home screen.
  const { next } = useLocalSearchParams<{ next?: string }>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [providers, setProviders] = useState<readonly { provider: string; displayName: string }[]>(
    [],
  );

  // oxlint-disable-next-line set-state-in-effect -- the fetch-on-mount
  // pattern: the value comes from the network, so it cannot be derived during
  // render or be state's initial value, and opening the screen *is* the event
  // that causes it. See app/(tabs)/notifications.tsx for the long version.
  useEffect(() => {
    let cancelled = false;

    const loadProviders = async () => {
      try {
        const items = await oauthProviders();
        if (!cancelled) setProviders(items);
      } catch {
        // An unreachable provider list is not a reason to block a password
        // sign-in, which is the path that always exists.
      }
    };

    void loadProviders();

    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);

    try {
      const result = await login({ email: email.trim(), password });

      if ('mfaRequired' in result) {
        // A challenge, not a session. The token is passed through the route
        // rather than stored: it is single-use, short-lived, and grants nothing
        // on its own, so the keychain would be the wrong place for it.
        router.push({
          pathname: '/(auth)/mfa',
          params: {
            mfaToken: result.mfaToken,
            methods: result.methods.join(','),
            ...(next === undefined ? {} : { next }),
          },
        });
        return;
      }

      resetEntitlements();
      await adoptSession(result);
      router.replace(returnPath(next) as never);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  const signInWith = async (provider: string): Promise<void> => {
    setBusy(true);
    setError(null);

    try {
      /*
       * `makeRedirectUri` builds `jeiger://auth` from the scheme in
       * `app.config.ts`, so the provider's allow-list and the app's registered
       * scheme are one value rather than two that can disagree.
       */
      const redirectUri = makeRedirectUri({ path: 'auth' });
      const start = await startOauth(provider as OauthProvider, redirectUri);

      /*
       * `openAuthSessionAsync`, not a `WebView`.
       *
       * Google refuses an embedded WebView outright, and an embedded browser is
       * also the version where this app could read the user's password at the
       * provider. The auth session hands the flow to Safari/Chrome Custom Tabs,
       * which shares the system cookie jar — so somebody already signed in to
       * Google does not type anything.
       */
      const outcome = await WebBrowser.openAuthSessionAsync(start.authorizationUrl, redirectUri);
      if (outcome.type !== 'success') return;

      const code = new URL(outcome.url).searchParams.get('code');
      if (code === null) {
        setError('That sign-in did not complete. Try again.');
        return;
      }

      const result = await completeOauth(provider as OauthProvider, {
        code,
        state: start.state,
        redirectUri,
      });

      if ('mfaRequired' in result) {
        router.push({
          pathname: '/(auth)/mfa',
          params: {
            mfaToken: result.mfaToken,
            methods: result.methods.join(','),
            ...(next === undefined ? {} : { next }),
          },
        });
        return;
      }

      resetEntitlements();
      await adoptSession(result);
      router.replace(returnPath(next) as never);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen scroll insetBottom testID="login-screen">
      <BrandHero />
      <ScreenHeader
        title="Sign in"
        subtitle={`${storefront.name} — local places, real plans.`}
        leading={<BrandMark />}
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <Input
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
          testID="login-email"
        />
        <Input
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          testID="login-password"
        />

        {error === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.stateExpired }}
            testID="login-error"
          >
            {error}
          </Text>
        )}

        <Button fullWidth loading={busy} onPress={() => void submit()} testID="login-submit">
          Sign in
        </Button>

        <Link href="/(auth)/phone" asChild>
          <Button variant="secondary" fullWidth testID="login-phone">
            Use a phone number
          </Button>
        </Link>

        {providers.length === 0 ? null : (
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              Or continue with
            </Text>
            {providers.map((option) => (
              <Button
                key={option.provider}
                variant="secondary"
                fullWidth
                disabled={busy}
                onPress={() => void signInWith(option.provider)}
                testID={`login-oauth-${option.provider}`}
              >
                {option.displayName}
              </Button>
            ))}
          </View>
        )}

        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Link href="/(auth)/forgot-password" style={linkStyle(theme)}>
            Forgot password
          </Link>
          <Link href="/(auth)/register" style={linkStyle(theme)} testID="login-register">
            Create an account
          </Link>
        </View>

        {/* TASK-252 (q1480): business sign-up is on the web; this is the way to it. */}
        <Text
          accessibilityRole="link"
          onPress={() => void openOnSite(forBusinessUrl())}
          style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          testID="login-for-business"
        >
          Own a business? <Text style={linkStyle(theme)}>JEIGER for Business</Text>
        </Text>
      </View>
    </Screen>
  );
}

function linkStyle(theme: ReturnType<typeof useTheme>) {
  return { ...theme.type.bodySm, color: theme.colors.brand };
}
