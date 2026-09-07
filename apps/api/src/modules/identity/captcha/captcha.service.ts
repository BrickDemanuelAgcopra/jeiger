/**
 * Is a CAPTCHA required here, and was one supplied? (`AUTH-4`)
 *
 * Two config rows decide everything: `security.captcha_provider` picks the
 * vendor (or `none`), and `security.captcha_required_on` lists the actions that
 * demand a solution. Both are rows rather than code because feature map §1
 * gives the Super Admin "CAPTCHA provider/settings", and because the moment a
 * platform actually needs a bot check on `login` is during an attack — which is
 * not the moment to be waiting on a deploy.
 *
 * **It fails closed, and that is the considered choice.** A provider that is
 * unreachable, misconfigured, or answering slowly produces a refusal. The
 * argument is the mirror of `RevocationCache`'s fail-open: there, a Redis blip
 * costs at most fifteen minutes of a revoked session, while failing closed
 * would take authentication down for everyone. Here, failing open means every
 * bot gets through for exactly as long as the outage lasts, and a CAPTCHA that
 * can be bypassed by making the provider unavailable is not a control. The
 * escape hatch is deliberate and documented: one config write sets
 * `security.captcha_provider = 'none'` and registration flows again.
 *
 * **A provider with no secret deployed is treated as `none`, not as broken.**
 * Turning the row on before mounting `CAPTCHA_SECRET_KEY` is an ordinary
 * ordering mistake during a rollout; refusing every registration until someone
 * notices would be a worse answer than logging it loudly and carrying on. The
 * log line is at `error` for exactly that reason.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { CaptchaAction, CaptchaProviderName } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CaptchaRejectedError } from '../identity.types.js';
import type { CaptchaProvider } from './captcha.types.js';
import { SiteVerifyCaptchaProvider } from './siteverify.adapter.js';

@Injectable()
export class CaptchaService {
  private readonly logger = new Logger(CaptchaService.name);

  /** Built once per provider name; each holds nothing but a secret and a URL. */
  private readonly providers = new Map<string, CaptchaProvider>();

  constructor(
    private readonly config: ConfigStore,
    private readonly env: EnvService,
  ) {}

  /**
   * Refuse the request unless this action's CAPTCHA requirement is satisfied.
   *
   * The whole of the guard's logic, in a service so that a controller, a
   * worker or a test can ask the same question without an `ExecutionContext`.
   */
  async assertSatisfied(
    action: CaptchaAction,
    token: string | undefined,
    remoteIp: string | undefined,
  ): Promise<void> {
    const provider = await this.activeProviderFor(action);
    if (provider === undefined) return;

    if (token === undefined || token.length === 0) {
      throw new CaptchaRejectedError('missing');
    }

    let verdict;
    try {
      verdict = await provider.verify({
        token,
        ...(remoteIp === undefined ? {} : { remoteIp }),
        action,
      });
    } catch (error) {
      this.logger.error(
        `the ${provider.name} bot check could not be reached, so the request is refused: ` +
          (error instanceof Error ? error.message : 'unknown error') +
          '. Set security.captcha_provider = "none" to disable it.',
      );
      throw new CaptchaRejectedError('unavailable');
    }

    if (!verdict.ok) {
      this.logger.debug(
        `${provider.name} refused a ${action} token: ${verdict.errors?.join(', ') ?? 'no reason given'}`,
      );
      throw new CaptchaRejectedError('invalid');
    }
  }

  /**
   * The provider that will actually be consulted for this action, or
   * `undefined` when none will be.
   *
   * Exposed so `/auth/*` responses and, later, the client SDK can tell a form
   * whether to render a widget at all.
   */
  async activeProviderFor(action: CaptchaAction): Promise<CaptchaProvider | undefined> {
    const required = await this.config.get('security.captcha_required_on');
    if (!required.includes(action)) return undefined;
    return this.activeProvider();
  }

  /** The configured provider, or `undefined` for `none` or an undeployed secret. */
  async activeProvider(): Promise<CaptchaProvider | undefined> {
    const name = await this.config.get('security.captcha_provider');
    if (name === 'none') return undefined;

    const provider = this.providerFor(name);
    if (!provider.isConfigured()) {
      this.logger.error(
        `security.captcha_provider is "${name}" but CAPTCHA_SECRET_KEY is not set, ` +
          'so no bot check is being performed.',
      );
      return undefined;
    }
    return provider;
  }

  private providerFor(name: Exclude<CaptchaProviderName, 'none'>): CaptchaProvider {
    const existing = this.providers.get(name);
    if (existing !== undefined) return existing;

    const created = new SiteVerifyCaptchaProvider(name, this.env.optional('CAPTCHA_SECRET_KEY'));
    this.providers.set(name, created);
    return created;
  }
}
