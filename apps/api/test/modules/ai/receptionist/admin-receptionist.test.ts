/**
 * P99d · `AIP-1`, `AI-1` — `GET /admin/ai/receptionist`, the one read §40 AI ▸
 * Receptionist/Host needs beyond the config rows: whether each telephony
 * provider can take a call in this deployment, and two platform counts.
 */

import { describe, expect, it } from 'vitest';
import { AdminReceptionistStatusSchema } from '@jeiger/contracts';

import { AdminReceptionistController } from '../../../../src/modules/ai/receptionist/admin-receptionist.controller.js';
import { TelephonyRegistry } from '../../../../src/modules/ai/receptionist/telephony/telephony.port.js';
import { FakeConfigStore } from '../../business/support/fakes.js';
import { FakeReceptionistStore, FakeTelephony } from './support/receptionist-fakes.js';

function setup(listed: string[]) {
  const store = new FakeReceptionistStore();
  const config = new FakeConfigStore({ 'receptionist.telephony_providers': listed } as never);
  const registry = new TelephonyRegistry(config as never);
  const telephony = new FakeTelephony();
  registry.register(telephony);
  const controller = new AdminReceptionistController(registry, store as never);
  return { store, telephony, controller };
}

function number(provider: string, businessId: string, releasedAt: Date | null = null) {
  return {
    id: `${provider}-${businessId}`,
    businessId,
    number: '+14155550100',
    provider,
    providerRef: 'ref',
    createdAt: new Date('2026-09-01T00:00:00Z'),
    releasedAt,
  };
}

function settingsRow(businessId: string, enabled: boolean) {
  return {
    businessId,
    enabled,
    mode: 'always' as const,
    agentName: 'Ava',
    voice: 'warm',
    locale: 'en-US',
    languages: [],
    greetings: [],
    faq: [],
    leadQuestions: [],
    transferPhoneEncrypted: null,
    recording: false,
    appointmentUrl: null,
    updatedBy: null,
    updatedAt: new Date('2026-09-01T00:00:00Z'),
  };
}

describe('GET /admin/ai/receptionist (P99d)', () => {
  it('lists the configured providers in order, then adapters nobody listed, and parses', async () => {
    const { controller } = setup(['acme', 'fake']);
    const status = await controller.status();

    expect(AdminReceptionistStatusSchema.parse(status)).toEqual(status);
    expect(status.providers.map((row) => [row.key, row.listed, row.implemented])).toEqual([
      // Listed but implemented by no adapter in this build: offered to nobody.
      ['acme', true, false],
      ['fake', true, true],
    ]);
    const acme = status.providers[0];
    expect(acme).toMatchObject({ credentials: false, webhookBase: false, incomingUrl: null });
    expect(status.preferred).toBe('fake');
  });

  it('says which half is missing and prefers nothing a number cannot be bought from', async () => {
    const { controller, telephony } = setup(['fake']);
    telephony.configured = false;

    const status = await controller.status();
    expect(status.providers).toEqual([
      {
        key: 'fake',
        listed: true,
        implemented: true,
        credentials: true,
        webhookBase: false,
        incomingUrl: null,
        liveNumbers: 0,
      },
    ]);
    // The registry's own answer, which is what `POST …/number` asks.
    expect(status.preferred).toBeNull();
  });

  it('shows the webhook a provider posts a call to once the base is deployed', async () => {
    const { controller } = setup(['fake']);
    const [fake] = (await controller.status()).providers;
    expect(fake?.incomingUrl).toBe('https://api.jeiger.test/api/v1/webhooks/voice/fake/incoming');
  });

  it('keeps an unlisted adapter in the table while numbers still answer through it', async () => {
    const { controller, store } = setup([]);
    store.numbers.push(
      number('fake', 'b1'),
      number('fake', 'b2'),
      number('fake', 'b3', new Date('2026-09-10T00:00:00Z')),
    );

    const status = await controller.status();
    expect(status.providers).toEqual([
      expect.objectContaining({ key: 'fake', listed: false, implemented: true, liveNumbers: 2 }),
    ]);
    // Unlisted: no new number is sold, although the two live ones keep ringing.
    expect(status.preferred).toBeNull();
  });

  it('counts businesses switched on and names none of them', async () => {
    const { controller, store } = setup(['fake']);
    store.settingsRows.set('b1', settingsRow('b1', true));
    store.settingsRows.set('b2', settingsRow('b2', false));
    store.settingsRows.set('b3', settingsRow('b3', true));
    store.numbers.push(number('fake', 'b1'));

    const status = await controller.status();
    expect(status.switchedOn).toBe(2);
    expect(JSON.stringify(status)).not.toMatch(/"b[123]"/u);
  });
});
