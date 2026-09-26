'use client';

/**
 * Integrations ▸ Webhooks — the platform endpoint forms (P91c's outbound
 * webhooks; P91d · TASK-091d; ADR-120).
 *
 * ## The secret is shown once, from the action's own answer
 *
 * Registering and rotating answer the `whsec_` secret; no read ever will again,
 * because the API keeps it sealed (P81b). So {@link SecretOnce} draws it from
 * the form's own result, and the page's `refresh()` re-renders the list around
 * a form that keeps its state. Leaving the page loses it — which is the point,
 * and the sentence says so.
 *
 * The register and edit forms keep what was typed on a refusal (`useKeptForm`):
 * `url` refusals (`insecure_scheme`, `forbidden_address`, `forbidden_port`,
 * `dns_failed`) are expected, and so is `flag` while `outbound_webhooks` is off.
 */

import { useActionState, useState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import type { WebhookDelivery, WebhookEndpoint, WebhookTopicView } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createWebhookAction,
  deleteWebhookAction,
  redeliverWebhookAction,
  rotateWebhookSecretAction,
  updateWebhookAction,
  type WebhookSecretResult,
} from '@/actions/integrations.actions';
import { FormMessage } from '@/components/form-message';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';

type SecretResult = ActionResult<WebhookSecretResult> | undefined;

function SecretOnce({ result }: { readonly result: SecretResult }): React.JSX.Element | null {
  if (result === undefined || !result.ok) return null;
  return (
    <output className="block space-y-1 rounded-md border border-border p-3 text-sm">
      <span className="block font-medium">Signing secret — shown once</span>
      <code className="block break-all font-mono text-xs" data-testid="webhook-secret">
        {result.data.secret}
      </code>
      <span className="block text-xs text-foreground-muted">
        Copy it into the receiver now. JEIGER keeps it sealed and will never show it again; if it is
        lost, rotate it.
      </span>
    </output>
  );
}

function Fields({
  topics,
  endpoint,
  result,
}: {
  readonly topics: readonly WebhookTopicView[];
  readonly endpoint?: WebhookEndpoint;
  readonly result: ActionResult<unknown> | undefined;
}): React.JSX.Element {
  const topicsError =
    fieldErrorOf(result, 'topics') ??
    (result !== undefined && !result.ok
      ? result.fieldErrors.find((error) => error.path.startsWith('topics.'))?.message
      : undefined);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="url"
          label="URL"
          required
          mono
          type="url"
          defaultValue={endpoint?.url}
          hint="https only, port 443 or 1024 and above, never a private or special-purpose address."
          error={fieldErrorOf(result, 'url')}
        />
        <Input
          name="description"
          label="Description"
          maxLength={200}
          defaultValue={endpoint?.description ?? ''}
          error={fieldErrorOf(result, 'description')}
        />
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Topics</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {topics.map((topic) => (
            <Checkbox
              key={topic.topic}
              name="topics"
              value={topic.topic}
              label={topic.topic}
              description={`${topic.description} Carries: ${topic.fields.join(', ')}.`}
              defaultChecked={endpoint?.topics.includes(topic.topic) ?? false}
            />
          ))}
        </div>
        {topicsError === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {topicsError}
          </p>
        )}
      </fieldset>
    </>
  );
}

/**
 * The register form, remounted for each registration: `useActionState` cannot
 * be reset, and the secret of the last endpoint must not linger beside a form
 * for the next one.
 */
export function WebhookCreatePanel({
  csrfField,
  topics,
}: {
  readonly csrfField: React.ReactNode;
  readonly topics: readonly WebhookTopicView[];
}): React.JSX.Element {
  const [round, setRound] = useState(0);
  return (
    <WebhookCreateForm
      key={round}
      csrfField={csrfField}
      topics={topics}
      onAnother={() => {
        setRound((value) => value + 1);
      }}
    />
  );
}

function WebhookCreateForm({
  csrfField,
  topics,
  onAnother,
}: {
  readonly csrfField: React.ReactNode;
  readonly topics: readonly WebhookTopicView[];
  readonly onAnother: () => void;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createWebhookAction);
  // Registered: the secret is the only thing left to do anything with, and a
  // second press of the same form would register the same URL twice.
  if (result?.ok === true) {
    return (
      <div className="space-y-3" data-testid="webhook-create">
        <SecretOnce result={result} />
        <Button type="button" size="sm" variant="secondary" onClick={onAnother}>
          Register another endpoint
        </Button>
      </div>
    );
  }
  return (
    <form {...formProps} className="space-y-3" data-testid="webhook-create">
      {csrfField}
      <Fields topics={topics} result={result} />
      <Button type="submit" loading={pending}>
        Register endpoint
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function WebhookEditForm({
  csrfField,
  topics,
  endpoint,
}: {
  readonly csrfField: React.ReactNode;
  readonly topics: readonly WebhookTopicView[];
  readonly endpoint: WebhookEndpoint;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(updateWebhookAction);
  return (
    <form {...formProps} className="space-y-3" data-testid="webhook-edit">
      {csrfField}
      <input type="hidden" name="endpointId" value={endpoint.id} />
      <Fields topics={topics} endpoint={endpoint} result={result} />
      <Select
        name="status"
        label="Status"
        defaultValue={endpoint.status}
        options={[
          { value: 'active', label: 'Active — deliveries are sent' },
          { value: 'disabled', label: 'Disabled — pending deliveries fail, nothing new is sent' },
        ]}
      />
      <Button type="submit" size="sm" loading={pending}>
        Save endpoint
      </Button>
      <FormMessage state={result} success="Saved." />
    </form>
  );
}

export function RotateSecretForm({
  csrfField,
  endpointId,
}: {
  readonly csrfField: React.ReactNode;
  readonly endpointId: string;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<SecretResult, FormData>(
    rotateWebhookSecretAction,
    undefined,
  );
  return (
    <form action={action} className="space-y-2">
      {csrfField}
      <input type="hidden" name="endpointId" value={endpointId} />
      <p className="text-sm text-foreground-muted">
        The old secret stops verifying the moment this is pressed — update the receiver straight
        away.
      </p>
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Rotate secret
      </Button>
      <FormMessage state={result} />
      <SecretOnce result={result} />
    </form>
  );
}

export function DeleteEndpointForm({
  csrfField,
  endpointId,
}: {
  readonly csrfField: React.ReactNode;
  readonly endpointId: string;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    deleteWebhookAction,
    undefined,
  );
  return (
    <form action={action} className="space-y-2">
      {csrfField}
      <input type="hidden" name="endpointId" value={endpointId} />
      <Checkbox
        name="confirm"
        required
        label="Delete it, with its deliveries and their attempt log"
      />
      <Button type="submit" size="sm" variant="danger" loading={pending}>
        Delete endpoint
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function RedeliverForm({
  csrfField,
  endpointId,
  delivery,
}: {
  readonly csrfField: React.ReactNode;
  readonly endpointId: string;
  readonly delivery: Pick<WebhookDelivery, 'id'>;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    redeliverWebhookAction,
    undefined,
  );
  return (
    <form action={action} className="space-y-2">
      {csrfField}
      <input type="hidden" name="endpointId" value={endpointId} />
      <input type="hidden" name="deliveryId" value={delivery.id} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Send again
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
