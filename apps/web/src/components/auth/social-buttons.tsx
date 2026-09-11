'use client';

/**
 * Google, Apple and Facebook sign-in (`AUTH-1`, feature map §1 row 2).
 *
 * ## The list comes from the server, and an absent provider is absent
 *
 * `GET /auth/oauth/providers` answers only the providers whose credentials are
 * actually deployed — "a provider appears only when `oauth.providers` has it
 * enabled with a client id **and** its credentials are deployed. A
 * half-configured provider is absent rather than broken." This component
 * renders what it is handed and invents nothing, so a button that exists always
 * works.
 *
 * The list is fetched server-side through `cachedOauthProviders` and passed
 * down as a prop — no round trip on first paint.
 *
 * ## `window.location.assign`, not a `<Link>`
 *
 * The authorize URL is on the provider's origin. A client-side navigation
 * cannot reach it, and rendering it as an `<a href>` before the round trip
 * would mean building the URL — with its `state` and PKCE challenge — in the
 * browser, where neither can be protected. So: press, ask the API for the URL,
 * then leave.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { OauthProvider } from '@jeiger/contracts';

import { mutationHeaders } from '@/lib/client/csrf-client';

export interface SocialButtonsProps {
  /** Resolved server-side from `/auth/oauth/providers`. */
  readonly providers: readonly string[];
}

const LABEL_KEY: Readonly<Record<OauthProvider, string>> = {
  google: 'google',
  apple: 'apple',
  facebook: 'facebook',
};

export function SocialButtons({ providers }: SocialButtonsProps): React.JSX.Element | null {
  const t = useTranslations('auth.social');
  const [starting, setStarting] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const available = providers.filter((name): name is OauthProvider => name in LABEL_KEY);
  if (available.length === 0) return null;

  async function start(provider: OauthProvider): Promise<void> {
    setStarting(provider);
    setError(undefined);

    try {
      const response = await fetch(`/api/auth/oauth/${provider}`, {
        method: 'POST',
        headers: mutationHeaders(),
        credentials: 'same-origin',
        body: '{}',
      });
      if (!response.ok) throw new Error('start');

      const { authorizationUrl } = (await response.json()) as { authorizationUrl: string };
      // Leaving the app entirely. `assign` rather than `replace` so the back
      // button returns to the sign-in page rather than skipping past it.
      window.location.assign(authorizationUrl);
    } catch {
      setStarting(undefined);
      setError(t('starting', { provider }));
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {/* A labelled divider. `aria-hidden` because the label is decorative —
          the buttons below name themselves ("Continue with Google"), so
          announcing "or continue with" as well is noise. */}
      <div className="flex items-center gap-3" aria-hidden="true">
        <span className="h-px flex-1 bg-border" />
        <span className="text-xs text-foreground-muted">{t('dividerWith')}</span>
        <span className="h-px flex-1 bg-border" />
      </div>

      {available.map((provider) => (
        <Button
          key={provider}
          type="button"
          variant="secondary"
          loading={starting === provider}
          onClick={() => void start(provider)}
        >
          {t(LABEL_KEY[provider])}
        </Button>
      ))}

      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
