'use client';

/**
 * Register a webhook endpoint, or change one's URL, description and topics
 * (P93c · feature map §36 row 1, "webhooks (retries, logs)"; P91c).
 *
 * The topics are the API's own list (`GET …/webhook-topics`), each with the
 * fields it carries, so an integrator sees what they will receive before
 * choosing it. Whether a URL may be reached — a private address, a port,
 * a name that does not resolve — is the service's to say after it resolves
 * the name; the refusal lands on the URL box, worded by its code.
 *
 * Registering answers the signing secret, once (`SecretOnce`). Editing never
 * touches the secret; rotating is its own control.
 */

import { useActionState, useId, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input } from '@jeiger/ui';
import type { WebhookEndpoint, WebhookTopicView } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { registerWebhook, updateWebhook, type SecretShown } from '@/actions/developer.actions';
import {
  DeveloperRefusal,
  FieldAlert,
  TEXTAREA,
  useFieldError,
} from '@/components/developer/developer-parts';
import { SecretOnce } from '@/components/developer/secret-once';
import { DEVELOPER_FIELDS as F } from '@/lib/developer-form';
import { WEBHOOK_OWNER_FIELD, type WebhookOwner } from '@/lib/webhook-owner';

export function WebhookForm({
  owner,
  topics,
  endpoint,
  csrfField,
}: {
  /** Whose endpoint: a listing's, or an organization's data feed. */
  readonly owner: WebhookOwner;
  readonly topics: readonly WebhookTopicView[];
  /** The endpoint being edited; absent to register a new one. */
  readonly endpoint?: WebhookEndpoint;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('developer.webhooks');
  const ids = useId();
  const [state, dispatch] = useActionState<ActionResult<SecretShown | null> | undefined, FormData>(
    endpoint === undefined ? registerWebhook : updateWebhook,
    IDLE,
  );
  const [pending, startSaving] = useTransition();
  const errorAt = useFieldError(state);
  const testId = endpoint === undefined ? 'webhook-register' : 'webhook-edit';

  return (
    <div className="flex flex-col gap-4">
      {state?.ok === true && state.data !== null ? (
        <SecretOnce
          subject={state.data.subject}
          secret={state.data.secret}
          testId="webhook-secret"
        />
      ) : null}
      <form
        action={dispatch}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          startSaving(() => dispatch(data));
        }}
        className="flex flex-col gap-4"
        data-testid={testId}
        noValidate
      >
        {csrfField}
        <input type="hidden" name={WEBHOOK_OWNER_FIELD[owner.type]} value={owner.id} />
        {endpoint === undefined ? null : (
          <>
            <input type="hidden" name="endpointId" value={endpoint.id} />
            <input type="hidden" name="intent" value="save" />
          </>
        )}

        <Input
          name={F.url}
          type="url"
          label={t('url')}
          hint={t('urlHint')}
          defaultValue={endpoint?.url ?? ''}
          maxLength={2048}
          required
          mono
          error={errorAt(F.url)}
          data-testid={`${testId}-url`}
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-description`} className="text-sm font-medium">
            {t('description')}
          </label>
          <textarea
            id={`${ids}-description`}
            name={F.description}
            rows={2}
            maxLength={200}
            defaultValue={endpoint?.description ?? ''}
            className={TEXTAREA}
            data-testid={`${testId}-description`}
          />
          <FieldAlert message={errorAt(F.description)} />
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t('topics')}</legend>
          {topics.map((topic) => (
            <Checkbox
              key={topic.topic}
              name={F.topics}
              value={topic.topic}
              defaultChecked={endpoint?.topics.includes(topic.topic) ?? false}
              label={<span className="font-mono text-xs">{topic.topic}</span>}
              description={
                topic.fields.length === 0
                  ? topic.description
                  : `${topic.description} ${t('carries', { fields: topic.fields.join(', ') })}`
              }
              data-testid={`${testId}-topic-${topic.topic}`}
            />
          ))}
          <FieldAlert message={errorAt(F.topics)} testId={`${testId}-topics-error`} />
        </fieldset>

        <DeveloperRefusal state={state} ownerType="business" testId={`${testId}-refusal`} />
        <div>
          <Button type="submit" loading={pending} data-testid={`${testId}-submit`}>
            {endpoint === undefined ? t('register') : t('save')}
          </Button>
        </div>
      </form>
    </div>
  );
}
