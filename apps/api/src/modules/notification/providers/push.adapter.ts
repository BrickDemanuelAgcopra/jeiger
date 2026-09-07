/**
 * Push — the seam P34 · TASK-034 completes.
 *
 * The P09 prompt is explicit that the push adapter is finished elsewhere
 * ("FCM/APNs (push adapter completed in P34)"), and there is nothing here to
 * finish it with: device tokens are registered by `apps/mobile`, which does not
 * exist yet, so every push would have zero recipients. Writing an FCM client now
 * would mean guessing at the token table P34 owns and shipping a credential path
 * (`FCM_SERVICE_ACCOUNT_PATH`) that nothing can validate.
 *
 * What ships instead is the **contract and the plumbing**: the `push` channel is
 * a real channel with real templates, real preferences, a real queue and a real
 * processor, and this adapter reports itself unconfigured. The pipeline's own
 * handling of "no provider for this channel" then applies — the delivery is
 * logged with outcome `failed` and provider `none`, and the job dead-letters
 * without retrying, which is visible in the dashboard rather than silent.
 *
 * That is deliberately *not* a silent success. An adapter that returned "sent"
 * would make every push template look healthy for the twenty-five prompts
 * between here and P34.
 *
 * **What P34 changes:** `isConfigured()` reads `FCM_PROJECT_ID` /
 * `APNS_TEAM_ID`, and `send()` fans out to FCM and APNs. Nothing else in this
 * module moves — the processor, the queue, the preference check and the log line
 * are already the ones a real push will use.
 */

import { Injectable } from '@nestjs/common';

import { EnvService } from '../../../env/env.service.js';
import type { OutboundPush, ProviderSendResult, PushProvider } from './provider.types.js';

@Injectable()
export class PushAdapter implements PushProvider {
  readonly name = 'fcm';

  constructor(private readonly env: EnvService) {}

  /**
   * False until P34.
   *
   * It reads the credentials it *will* need rather than returning a hard-coded
   * `false`, so a deployment that configures FCM before P34 lands gets a clear
   * "not implemented" from `send()` rather than a silently skipped channel — and
   * so the line P34 has to change is a body, not a signature.
   */
  isConfigured(): boolean {
    return (
      this.env.optional('FCM_PROJECT_ID') !== undefined ||
      this.env.optional('APNS_TEAM_ID') !== undefined
    );
  }

  send(_message: OutboundPush): Promise<ProviderSendResult> {
    return Promise.reject(
      new Error(
        'The push adapter is completed in P34 · TASK-034, together with device-token registration ' +
          'in apps/mobile. Until then the push channel has no transport.',
      ),
    );
  }
}
