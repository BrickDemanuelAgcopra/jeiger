/**
 * A business's AI receptionist: its settings and its dedicated number (P99a ·
 * `AIP-1`; feature map §23 "Enable & configure"; ADR-133 §3).
 *
 * - **Saving settings that switch it on** asks the owner's
 *   `can('receptionist')` (q868) and checks the languages and voice against
 *   `receptionist.languages`/`.voices`, so a business cannot choose a voice
 *   that cannot speak one of its languages. **Switching it off** is never
 *   gated — finishing with a thing is not what the add-on sells (ADR-089 §2).
 * - **The transfer number** is sealed (`CONTACT_VAULT`), often somebody's
 *   own mobile.
 * - **A number** is bought from the preferred configured provider in the
 *   listing's country, one live number per business (a unique index, so two
 *   racing purchases leave one — the loser's number is released again at once).
 *   Releasing one is never gated; it goes back to the provider that sold it.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DEFAULT_RECEPTIONIST_SETTINGS,
  ReceptionistNumberRequestSchema,
  ReceptionistSettingsWriteSchema,
  receptionistCatalogueOf,
  receptionistSettingsProblem,
  type ReceptionistCatalogue,
  type ReceptionistNumber,
  type ReceptionistSettings,
  type ReceptionistSettingsWrite,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { ReceptionistAccess } from './receptionist-access.service.js';
import { ReceptionistRejectedError, parse } from './receptionist.errors.js';
import {
  ReceptionistStore,
  type ReceptionistNumberRow,
  type ReceptionistSettingsRow,
} from './receptionist.store.js';
import { TelephonyRegistry, TelephonyUnavailableError } from './telephony/telephony.port.js';

/** What a business has configured, as the contracts shape, with its row when there is one. */
export interface EffectiveSettings {
  readonly settings: ReceptionistSettingsWrite;
  readonly row: ReceptionistSettingsRow | null;
}

@Injectable()
export class ReceptionistSettingsService {
  private readonly logger = new Logger(ReceptionistSettingsService.name);

  constructor(
    private readonly store: ReceptionistStore,
    private readonly access: ReceptionistAccess,
    private readonly config: ConfigStore,
    private readonly telephony: TelephonyRegistry,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
  ) {}

  /** The settings in force: the row's, or the defaults for a business that saved nothing. */
  async effective(businessId: string): Promise<EffectiveSettings> {
    const row = await this.store.settings(businessId);
    if (row === null) return { settings: DEFAULT_RECEPTIONIST_SETTINGS, row: null };
    return {
      row,
      settings: {
        enabled: row.enabled,
        mode: row.mode,
        agentName: row.agentName,
        voice: row.voice,
        locale: row.locale,
        languages: [...row.languages],
        greetings: [...row.greetings],
        faq: [...row.faq],
        leadQuestions: [...row.leadQuestions],
        transferNumber:
          row.transferPhoneEncrypted === null
            ? null
            : this.vault.open('receptionist_settings.transfer_phone', row.transferPhoneEncrypted),
        recording: row.recording,
        appointmentUrl: row.appointmentUrl,
      },
    };
  }

  async view(businessId: string): Promise<ReceptionistSettings> {
    const [{ settings, row }, number] = await Promise.all([
      this.effective(businessId),
      this.store.liveNumberOf(businessId),
    ]);
    return {
      businessId,
      settings,
      number: number === null ? null : numberView(number),
      updatedAt: row === null ? null : row.updatedAt.toISOString(),
    };
  }

  /**
   * What the settings form may offer (P99c): the catalogues read **as `save`
   * reads them** (the same two config rows, checked by the same
   * `receptionistSettingsProblem`), the platform's sentences a caller hears
   * when the business writes none, and whether a number could be bought —
   * `TelephonyRegistry.preferred()`, the adapter `provisionNumber` would ask.
   * Never gated: it describes the form, it buys nothing.
   */
  async catalogue(businessId: string): Promise<ReceptionistCatalogue> {
    const facts = await this.access.facts(businessId);
    if (facts === undefined) throw new ReceptionistRejectedError('not_found', 'Not found.');
    const [languages, voices, phrases, { settings }, numbersAvailable] = await Promise.all([
      this.config.get('receptionist.languages'),
      this.config.get('receptionist.voices'),
      this.config.get('receptionist.phrases'),
      this.effective(businessId),
      this.telephony.preferred().then(
        () => true,
        (error: unknown) => {
          if (error instanceof TelephonyUnavailableError) return false;
          throw error;
        },
      ),
    ]);
    return receptionistCatalogueOf({
      languages,
      voices,
      phrases,
      businessName: facts.name,
      agentName: settings.agentName,
      numbersAvailable,
    });
  }

  async save(businessId: string, body: unknown, actorId: string): Promise<ReceptionistSettings> {
    const write = parse(ReceptionistSettingsWriteSchema, body);
    if (write.enabled) await this.access.assertAllowed(businessId);
    else if ((await this.access.facts(businessId)) === undefined) {
      throw new ReceptionistRejectedError('not_found', 'Not found.');
    }
    const [languages, voices] = await Promise.all([
      this.config.get('receptionist.languages'),
      this.config.get('receptionist.voices'),
    ]);
    const problem = receptionistSettingsProblem(write, { languages, voices });
    if (problem !== null) {
      throw new ReceptionistRejectedError('invalid', problem.message, { field: problem.field });
    }
    await this.store.saveSettings({
      businessId,
      enabled: write.enabled,
      mode: write.mode,
      agentName: write.agentName,
      voice: write.voice,
      locale: write.locale,
      languages: write.languages,
      greetings: write.greetings,
      faq: write.faq,
      leadQuestions: write.leadQuestions,
      transferPhoneEncrypted:
        write.transferNumber === null
          ? null
          : this.vault.seal('receptionist_settings.transfer_phone', write.transferNumber).envelope,
      recording: write.recording,
      appointmentUrl: write.appointmentUrl,
      updatedBy: actorId,
    });
    return this.view(businessId);
  }

  /** Switch the receptionist off, keeping everything else. Never gated. */
  async disable(businessId: string, actorId: string): Promise<ReceptionistSettings> {
    const row = await this.store.settings(businessId);
    if (row !== null && row.enabled) {
      const { updatedAt: _updatedAt, ...kept } = row;
      await this.store.saveSettings({ ...kept, enabled: false, updatedBy: actorId });
    } else if ((await this.access.facts(businessId)) === undefined) {
      throw new ReceptionistRejectedError('not_found', 'Not found.');
    }
    return this.view(businessId);
  }

  async provisionNumber(
    businessId: string,
    body: unknown,
    actorId: string,
  ): Promise<ReceptionistNumber> {
    const request = parse(ReceptionistNumberRequestSchema, body ?? {});
    const facts = await this.access.assertAllowed(businessId);
    if (facts.country === null) {
      throw new ReceptionistRejectedError(
        'no_country',
        'The listing has no country, so no local number can be chosen for it.',
      );
    }
    if ((await this.store.liveNumberOf(businessId)) !== null) {
      throw new ReceptionistRejectedError('number_exists', 'This business already has a number.');
    }

    let adapter;
    try {
      adapter = await this.telephony.preferred();
    } catch (error) {
      if (error instanceof TelephonyUnavailableError) {
        throw new ReceptionistRejectedError('telephony_unavailable', error.message);
      }
      throw error;
    }

    let bought;
    try {
      bought = await adapter.provisionNumber({
        country: facts.country,
        areaCode: request.areaCode,
        voiceUrl: adapter.webhookUrl('incoming'),
        statusUrl: adapter.webhookUrl('status'),
      });
    } catch (error) {
      if (error instanceof TelephonyUnavailableError) {
        throw new ReceptionistRejectedError('telephony_unavailable', error.message);
      }
      throw error;
    }

    const row = await this.store.insertNumber({
      businessId,
      number: bought.number,
      provider: adapter.name,
      providerRef: bought.providerRef,
      createdBy: actorId,
    });
    if (row === null) {
      // Another purchase won the race: give this one back rather than pay for two.
      await adapter.releaseNumber(bought.providerRef).catch((error: unknown) => {
        this.logger.error(
          `could not release a duplicate number (${bought.providerRef}): ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      });
      throw new ReceptionistRejectedError('number_exists', 'This business already has a number.');
    }
    return numberView(row);
  }

  async releaseNumber(businessId: string, now = new Date()): Promise<void> {
    const number = await this.store.liveNumberOf(businessId);
    if (number === null) {
      throw new ReceptionistRejectedError('no_number', 'This business has no number.');
    }
    const adapter = this.telephony.byName(number.provider);
    if (adapter === undefined || !adapter.isConfigured()) {
      throw new ReceptionistRejectedError(
        'telephony_unavailable',
        'The provider that sold this number is not available to release it.',
      );
    }
    await adapter.releaseNumber(number.providerRef);
    await this.store.releaseNumber(number.id, now);
  }
}

function numberView(row: ReceptionistNumberRow): ReceptionistNumber {
  return {
    id: row.id,
    number: row.number,
    provider: row.provider,
    provisionedAt: row.createdAt.toISOString(),
  };
}
