'use client';

/**
 * Sign in with a passkey (`AUTH-4` — "Passkeys / biometric").
 *
 * ## Three steps, and the middle one is the browser's
 *
 * 1. `POST /api/auth/passkey { step: 'options' }` — the API issues a challenge.
 * 2. `startAuthentication()` — the browser prompts for Face ID, Touch ID,
 *    Windows Hello or a security key and signs the challenge. **Nothing
 *    secret leaves the device**; the private key never has.
 * 3. `POST /api/auth/passkey { step: 'verify', … }` — the API checks the
 *    signature against the stored public key and answers a session.
 *
 * ## Support is detected, not assumed
 *
 * `browserSupportsWebAuthn()` from `@simplewebauthn/browser@14` — the matching
 * major to the API's `@simplewebauthn/server@14`. A browser without it gets a
 * disabled control with an explanation rather than a button that throws when
 * pressed.
 *
 * ## A cancelled prompt is not an error
 *
 * Dismissing the system dialog throws `NotAllowedError`, which is the user
 * saying "not now". Rendering that as a failure would teach people that the
 * passkey button is broken. It resets silently; anything else is reported.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { Button } from '@jeiger/ui';

import { CSRF_HEADER } from '@/lib/csrf-field';
import { readCsrfCookie } from '@/lib/client/csrf-client';
import { safeReturnTo } from '@/lib/routes';

export interface PasskeyButtonProps {
  /** Present when answering a pending login's second factor. */
  readonly mfaToken?: string | undefined;
  readonly next?: string | undefined;
}

export function PasskeyButton({ mfaToken, next }: PasskeyButtonProps): React.JSX.Element {
  const t = useTranslations('auth.mfa');
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  // Evaluated at render rather than in an effect: it reads only
  // `window.PublicKeyCredential`, and an effect would flash an enabled button
  // on a browser that cannot use it.
  const supported = typeof window !== 'undefined' && browserSupportsWebAuthn();

  async function signIn(): Promise<void> {
    setPending(true);
    setError(undefined);

    try {
      const headers = {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: readCsrfCookie(),
      };

      const optionsResponse = await fetch('/api/auth/passkey', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify({ step: 'options', ...(mfaToken === undefined ? {} : { mfaToken }) }),
      });
      if (!optionsResponse.ok) throw new Error('options');

      /*
       * The options document is typed as the SDK's own request shape rather
       * than as a `Record`. It is handed straight to the browser and its
       * contents are the API's to decide — the two options schemas in
       * `@jeiger/contracts` are deliberately loose "because WebAuthn L3 keeps
       * adding fields, and a schema that stripped an unknown key would break
       * the browser call rather than catch a bug".
       */
      const issued = (await optionsResponse.json()) as {
        challengeId: string;
        options: PublicKeyCredentialRequestOptionsJSON;
      };

      // Step 2 — the device. Throws `NotAllowedError` if the user dismisses it.
      const assertion = await startAuthentication({ optionsJSON: issued.options });

      const verifyResponse = await fetch('/api/auth/passkey', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify({
          step: 'verify',
          challengeId: issued.challengeId,
          ...(mfaToken === undefined ? {} : { mfaToken }),
          ...assertion,
        }),
      });
      if (!verifyResponse.ok) throw new Error('verify');

      // The session cookies are set. `refresh()` re-renders the server tree so
      // the layout picks up the new session, then the navigation lands.
      router.replace(safeReturnTo(next));
      router.refresh();
    } catch (caught) {
      // A dismissed prompt is a decision, not a failure — see the header.
      const dismissed = caught instanceof Error && caught.name === 'NotAllowedError';
      if (!dismissed) setError(t('passkeyUnsupported'));
    } finally {
      setPending(false);
    }
  }

  if (!supported) {
    return (
      <p className="text-sm text-foreground-muted">{t('passkeyUnsupported')}</p>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="secondary"
        loading={pending}
        onClick={() => void signIn()}
      >
        {pending ? t('passkeyPrompt') : t('usePasskey')}
      </Button>
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
