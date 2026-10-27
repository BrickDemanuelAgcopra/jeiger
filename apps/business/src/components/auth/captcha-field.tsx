'use client';

/**
 * The CAPTCHA widget (`AUTH-4`, feature map §1 "CAPTCHA") — the consumer
 * register form's, ported for the business sign-up form (TASK-198, PRD §12
 * q1305: CAPTCHA parity). Same env (`NEXT_PUBLIC_CAPTCHA_PROVIDER`,
 * `NEXT_PUBLIC_CAPTCHA_SITE_KEY`, both in `businessEnvSchema` through
 * `webEnvSchema`), same field name, same `none` → nothing.
 *
 * ## Which provider, and how the browser learns it
 *
 * `security.captcha_provider` is a config row the API reads and enforces, but
 * no endpoint exposes it — and the browser has to know which script to load
 * before it can render anything. So the provider and site key arrive as
 * `NEXT_PUBLIC_*` (a site key is public by definition; it appears in the
 * widget's own markup), which mirrors `NEXT_PUBLIC_MAPS_PUBLIC_KEY`.
 *
 * **The two can drift**, and the failure is visible rather than silent: a
 * widget for the wrong provider produces a token the API refuses with
 * `captcha_required`. Confirmed with the user; PRD §12 records that a public
 * `/auth/config` endpoint is the better long-term answer.
 *
 * ## `none` renders nothing, and that is a supported state
 *
 * `CaptchaService`'s own header names `security.captcha_provider = 'none'` as
 * the documented escape hatch, and it is the local-development default. This
 * component renders no widget and contributes no token; the API accepts the
 * request. A component that rendered a broken widget instead would make every
 * developer's first registration fail.
 *
 * ## The script is loaded, not bundled
 *
 * All three providers publish a script on their own origin. Under the strict
 * CSP those origins are **not** in `script-src` — `'strict-dynamic'` means a
 * host allow-list is ignored anyway, and what makes this work is that
 * `next/script` injects the tag from a nonced script, so the browser trusts it
 * transitively. That is the property `'strict-dynamic'` exists for, and it is
 * why no vendor domain has to be added to the policy.
 */

import Script from 'next/script';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

/** The providers `CAPTCHA_PROVIDERS` names, minus `none`. */
type Provider = 'turnstile' | 'hcaptcha' | 'recaptcha';

const SCRIPT_SRC: Readonly<Record<Provider, string>> = {
  turnstile: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
  hcaptcha: 'https://js.hcaptcha.com/1/api.js?render=explicit',
  recaptcha: 'https://www.google.com/recaptcha/api.js?render=explicit',
};

/** The global each vendor's script installs. Narrowed to the two calls used. */
interface CaptchaGlobal {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId?: string): void;
}

const GLOBAL_NAME: Readonly<Record<Provider, string>> = {
  turnstile: 'turnstile',
  hcaptcha: 'hcaptcha',
  recaptcha: 'grecaptcha',
};

export interface CaptchaFieldProps {
  /** The form field the token is submitted in. The API's DTO calls it this. */
  readonly name?: string;
}

export function CaptchaField({
  name = 'captchaToken',
}: CaptchaFieldProps): React.JSX.Element | null {
  const t = useTranslations('signUp.captcha');
  const containerId = useId();
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | undefined>(undefined);
  const [token, setToken] = useState('');
  const [ready, setReady] = useState(false);

  const provider = process.env['NEXT_PUBLIC_CAPTCHA_PROVIDER'] as Provider | 'none' | undefined;
  const siteKey = process.env['NEXT_PUBLIC_CAPTCHA_SITE_KEY'];

  const active: Provider | undefined =
    provider !== undefined && provider !== 'none' && siteKey !== undefined && siteKey.length > 0
      ? provider
      : undefined;

  useEffect(() => {
    if (active === undefined || !ready || container.current === null) return;
    // Already rendered — a second `render` call on the same container throws in
    // every one of the three SDKs.
    if (widgetId.current !== undefined) return;

    const api = (globalThis as Record<string, unknown>)[GLOBAL_NAME[active]] as
      CaptchaGlobal | undefined;
    if (api === undefined) return;

    widgetId.current = api.render(container.current, {
      sitekey: siteKey,
      callback: (value: string) => setToken(value),
      // A token is single-use and short-lived. Clearing it on expiry means the
      // form submits nothing rather than something the API will reject.
      'expired-callback': () => setToken(''),
      'error-callback': () => setToken(''),
    });
  }, [active, ready, siteKey]);

  if (active === undefined) return null;

  return (
    <div className="flex flex-col gap-2">
      <Script src={SCRIPT_SRC[active]} strategy="lazyOnload" onReady={() => setReady(true)} />
      {/* The widget is an iframe with its own accessible name from the vendor;
          this label names the *group* so the field has a purpose in the form. */}
      <span className="text-sm text-foreground-muted" id={`${containerId}-label`}>
        {t('label')}
      </span>
      <div ref={container} id={containerId} aria-labelledby={`${containerId}-label`} />
      {/* The token travels as an ordinary form field, so the no-JavaScript
          Server Action path and the fetch path submit it identically. */}
      <input type="hidden" name={name} value={token} readOnly />
      {token === '' ? (
        <output className="block text-sm text-foreground-muted">{t('pending')}</output>
      ) : null}
    </div>
  );
}
