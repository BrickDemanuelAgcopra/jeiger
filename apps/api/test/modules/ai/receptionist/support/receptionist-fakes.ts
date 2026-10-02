/**
 * Fakes for the AI receptionist's unit tests (P99a · `AIP-1`).
 *
 * `FakeReceptionistStore` keeps the SQL store's **guards** — the unique
 * provider call id, the turn's version check, "the first end wins", one
 * recording per call, never over a redacted row — because the call-flow tests
 * make claims about exactly those. `FakeTelephony` renders actions as JSON so a
 * test reads what the caller would hear; `ScriptedAiProvider` answers a queue
 * of completions through the **real** `AiService` (the P84a rule).
 */

import type {
  AiChatRequest,
  AiChatResponse,
} from '../../../../../src/modules/ai/providers/ai-provider.port.js';
import type { CallAction, ReceptionistWebhookEvent } from '@jeiger/contracts';

import type {
  CallListFilter,
  CallProgress,
  NewCall,
  ReceptionistCallRow,
  ReceptionistNumberRow,
  ReceptionistSettingsRow,
  ReceptionistSettingsWriteRow,
} from '../../../../../src/modules/ai/receptionist/receptionist.store.js';
import type {
  ProvisionRequest,
  RenderContext,
  TelephonyAdapter,
  TelephonyEvent,
} from '../../../../../src/modules/ai/receptionist/telephony/telephony.port.js';
import type { ContactField } from '../../../../../src/modules/identity/crypto/contact-vault.port.js';
import { FakeAiProvider } from '../../support/ai-fakes.js';

let sequence = 0;
const nextId = () => {
  sequence += 1;
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
};

export class FakeReceptionistStore {
  settingsRows = new Map<string, ReceptionistSettingsRow>();
  numbers: ReceptionistNumberRow[] = [];
  calls: ReceptionistCallRow[] = [];
  blocked = new Map<string, string | null>();

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({});
  }

  async settings(businessId: string): Promise<ReceptionistSettingsRow | null> {
    return this.settingsRows.get(businessId) ?? null;
  }

  async saveSettings(row: ReceptionistSettingsWriteRow): Promise<ReceptionistSettingsRow> {
    const saved = { ...row, updatedAt: new Date('2026-09-29T12:00:00Z') };
    this.settingsRows.set(row.businessId, saved);
    return saved;
  }

  async liveNumberOf(businessId: string): Promise<ReceptionistNumberRow | null> {
    return this.numbers.find((n) => n.businessId === businessId && n.releasedAt === null) ?? null;
  }

  async platformCounts(): Promise<{ liveNumbers: Map<string, number>; switchedOn: number }> {
    const liveNumbers = new Map<string, number>();
    for (const n of this.numbers) {
      if (n.releasedAt === null)
        liveNumbers.set(n.provider, (liveNumbers.get(n.provider) ?? 0) + 1);
    }
    const switchedOn = [...this.settingsRows.values()].filter((row) => row.enabled).length;
    return { liveNumbers, switchedOn };
  }

  async liveNumberByE164(number: string): Promise<ReceptionistNumberRow | null> {
    return this.numbers.find((n) => n.number === number && n.releasedAt === null) ?? null;
  }

  async insertNumber(input: {
    businessId: string;
    number: string;
    provider: string;
    providerRef: string;
  }): Promise<ReceptionistNumberRow | null> {
    const live = this.numbers.some(
      (n) =>
        n.releasedAt === null && (n.businessId === input.businessId || n.number === input.number),
    );
    if (live) return null;
    const row: ReceptionistNumberRow = {
      id: nextId(),
      businessId: input.businessId,
      number: input.number,
      provider: input.provider,
      providerRef: input.providerRef,
      createdAt: new Date('2026-09-29T12:00:00Z'),
      releasedAt: null,
    };
    this.numbers.push(row);
    return row;
  }

  async releaseNumber(id: string, now: Date): Promise<void> {
    this.numbers = this.numbers.map((n) =>
      n.id === id && n.releasedAt === null ? { ...n, releasedAt: now } : n,
    );
  }

  async openCall(call: NewCall): Promise<{ row: ReceptionistCallRow; created: boolean }> {
    const existing = this.calls.find(
      (c) => c.provider === call.provider && c.providerCallId === call.providerCallId,
    );
    if (existing !== undefined) return { row: existing, created: false };
    const row: ReceptionistCallRow = {
      ...call,
      id: nextId(),
      version: 0,
      callerName: null,
      message: null,
      lead: [],
      links: [],
      skills: [],
      transferred: false,
      recordingRef: null,
      recordingDeletedAt: null,
      transcript: null,
      summary: null,
      summarisedAt: null,
      redactedAt: null,
      endedAt: call.status === 'completed' ? call.startedAt : null,
      durationSeconds: null,
    };
    this.calls.push(row);
    return { row, created: true };
  }

  async callById(id: string): Promise<ReceptionistCallRow | null> {
    return this.calls.find((c) => c.id === id) ?? null;
  }

  async callByProviderRef(provider: string, ref: string): Promise<ReceptionistCallRow | null> {
    return this.calls.find((c) => c.provider === provider && c.providerCallId === ref) ?? null;
  }

  async advanceCall(id: string, version: number, progress: CallProgress): Promise<boolean> {
    const row = this.calls.find((c) => c.id === id);
    if (row === undefined || row.version !== version || row.redactedAt !== null) return false;
    this.replace({ ...row, ...progress, version: row.version + 1 });
    return true;
  }

  async endCall(
    provider: string,
    ref: string,
    ended: { at: Date; durationSeconds: number | null },
  ): Promise<ReceptionistCallRow | null> {
    const row = await this.callByProviderRef(provider, ref);
    if (row === null || row.status !== 'in_progress') return null;
    const done: ReceptionistCallRow = {
      ...row,
      status: 'completed',
      endedAt: ended.at,
      durationSeconds: ended.durationSeconds ?? row.durationSeconds,
      outcome: row.outcome ?? 'abandoned',
    };
    this.replace(done);
    return done;
  }

  async setRecording(
    provider: string,
    ref: string,
    recordingRef: string,
  ): Promise<ReceptionistCallRow | null> {
    const row = await this.callByProviderRef(provider, ref);
    if (row === null || row.recordingRef !== null || row.redactedAt !== null) return null;
    const next = { ...row, recordingRef };
    this.replace(next);
    return next;
  }

  async setSummary(
    id: string,
    transcript: string | null,
    summary: string | null,
    now: Date,
  ): Promise<boolean> {
    const row = this.calls.find((c) => c.id === id);
    if (row === undefined || row.redactedAt !== null || row.summarisedAt !== null) return false;
    this.replace({ ...row, transcript, summary, summarisedAt: now });
    return true;
  }

  async callsFromSince(businessId: string, callerIndex: string, since: Date): Promise<number> {
    return this.calls.filter(
      (c) => c.businessId === businessId && c.callerIndex === callerIndex && c.startedAt >= since,
    ).length;
  }

  async listCalls(businessId: string, filter: CallListFilter): Promise<ReceptionistCallRow[]> {
    return this.calls
      .filter(
        (c) =>
          c.businessId === businessId &&
          (filter.outcome === undefined || c.outcome === filter.outcome) &&
          (filter.before === undefined || c.startedAt < filter.before),
      )
      .toSorted((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, filter.limit);
  }

  async outcomeCounts(businessId: string, since: Date) {
    const groups = new Map<string | null, { calls: number; seconds: number }>();
    for (const c of this.calls) {
      if (c.businessId !== businessId || c.startedAt < since) continue;
      const group = groups.get(c.outcome) ?? { calls: 0, seconds: 0 };
      group.calls += 1;
      group.seconds += c.durationSeconds ?? 0;
      groups.set(c.outcome, group);
    }
    return [...groups.entries()].map(([outcome, group]) => ({
      outcome: outcome as ReceptionistCallRow['outcome'],
      calls: group.calls,
      seconds: group.seconds,
    }));
  }

  async isBlocked(businessId: string, callerIndex: string): Promise<boolean> {
    return this.blocked.has(`${businessId}|${callerIndex}`);
  }

  async blockedAmong(businessId: string, indexes: readonly string[]): Promise<Set<string>> {
    return new Set(indexes.filter((index) => this.blocked.has(`${businessId}|${index}`)));
  }

  async block(businessId: string, callerIndex: string, blockedBy: string): Promise<void> {
    this.blocked.set(`${businessId}|${callerIndex}`, blockedBy);
  }

  async unblock(businessId: string, callerIndex: string): Promise<void> {
    this.blocked.delete(`${businessId}|${callerIndex}`);
  }

  async recordingsDue(before: Date, limit: number) {
    return this.calls
      .filter(
        (c) => c.recordingRef !== null && c.recordingDeletedAt === null && c.startedAt < before,
      )
      .toSorted((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
      .slice(0, limit)
      .map((c) => ({ id: c.id, provider: c.provider, recordingRef: c.recordingRef as string }));
  }

  async markRecordingDeleted(id: string, now: Date): Promise<void> {
    const row = this.calls.find((c) => c.id === id);
    if (row !== undefined && row.recordingDeletedAt === null) {
      this.replace({ ...row, recordingDeletedAt: now });
    }
  }

  async redactBefore(before: Date, now: Date, limit: number): Promise<number> {
    const due = this.calls
      .filter((c) => c.redactedAt === null && c.startedAt < before && c.status === 'completed')
      .toSorted((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
      .slice(0, limit);
    for (const row of due) {
      this.replace({
        ...row,
        redactedAt: now,
        state: null,
        lastActions: [],
        callerName: null,
        message: null,
        lead: [],
        transcript: null,
        summary: null,
        callerPhoneEncrypted: null,
        callerIndex: null,
      });
    }
    return due.length;
  }

  private replace(row: ReceptionistCallRow): void {
    this.calls = this.calls.map((c) => (c.id === row.id ? row : c));
  }
}

/** `CONTACT_VAULT` with a readable envelope and the value itself as its index. */
export class FakeVault {
  seal(field: ContactField, value: string) {
    return { envelope: Buffer.from(`${field}|${value}`), index: `idx:${value}` };
  }

  open(field: ContactField, envelope: Buffer): string {
    const [sealedAs, value] = envelope.toString('utf8').split('|');
    if (sealedAs !== field) throw new Error(`sealed as ${sealedAs}, opened as ${field}`);
    return value ?? '';
  }
}

/** What a caller would hear: the actions the machine produced, as JSON. */
export interface Rendered {
  readonly callId: string | null;
  readonly actions: CallAction[];
  readonly voices: Record<string, string | undefined>;
}

export class FakeTelephony implements TelephonyAdapter {
  readonly name = 'fake';
  configured = true;
  provisioned: ProvisionRequest[] = [];
  released: string[] = [];
  failReleasing = new Set<string>();
  deletedRecordings: string[] = [];
  failDeleting = new Set<string>();
  fetched: string[] = [];
  private numberSequence = 0;

  isConfigured(): boolean {
    return this.configured;
  }

  /** `configured` is the webhook base; the fake's credentials are always present. */
  readiness(): { credentials: boolean; webhookBase: boolean } {
    return { credentials: true, webhookBase: this.configured };
  }

  webhookUrl(event: ReceptionistWebhookEvent): string {
    return `https://api.jeiger.test/api/v1/webhooks/voice/fake/${event}`;
  }

  trackingWebhookUrl(event: 'incoming' | 'status'): string {
    return `https://api.jeiger.test/api/v1/webhooks/voice/fake/tracking/${event}`;
  }

  async provisionNumber(request: ProvisionRequest) {
    this.provisioned.push(request);
    this.numberSequence += 1;
    return {
      number: `+1415555${String(this.numberSequence).padStart(4, '0')}`,
      providerRef: `ref-${this.numberSequence}`,
    };
  }

  async releaseNumber(providerRef: string): Promise<void> {
    if (this.failReleasing.has(providerRef)) throw new Error('provider refused');
    this.released.push(providerRef);
  }

  verify(): boolean {
    return true;
  }

  parse(): TelephonyEvent | null {
    return null;
  }

  render(actions: readonly CallAction[], context: RenderContext) {
    const voices: Record<string, string | undefined> = {};
    for (const action of actions) {
      if (action.type === 'say') voices[action.line.locale] = context.voiceFor(action.line.locale);
      if (action.type === 'gather') {
        for (const line of action.prompt) voices[line.locale] = context.voiceFor(line.locale);
      }
    }
    return {
      contentType: 'application/json',
      body: JSON.stringify({ callId: context.callId, actions, voices }),
    };
  }

  async fetchRecording(recordingRef: string) {
    this.fetched.push(recordingRef);
    return { data: Buffer.from(`audio:${recordingRef}`), mimeType: 'audio/mpeg' };
  }

  async deleteRecording(recordingRef: string): Promise<void> {
    if (this.failDeleting.has(recordingRef)) throw new Error('provider down');
    this.deletedRecordings.push(recordingRef);
  }
}

export function heard(rendered: { body: string }): Rendered {
  return JSON.parse(rendered.body) as Rendered;
}

/** Everything a caller hears, in order. */
export function spokenIn(rendered: Rendered): string[] {
  return rendered.actions.flatMap((action) =>
    action.type === 'say'
      ? [action.line.text]
      : action.type === 'gather'
        ? action.prompt.map((line) => line.text)
        : [],
  );
}

/** A model that answers a queue of completions, then the last one again. */
export class ScriptedAiProvider extends FakeAiProvider {
  private readonly script: string[];

  constructor(
    script: readonly string[],
    options: ConstructorParameters<typeof FakeAiProvider>[0] = {},
  ) {
    super({ capabilities: ['chat', 'transcribe'], ...options });
    this.script = [...script];
  }

  push(...answers: string[]): void {
    this.script.push(...answers);
  }

  /** P99b: replace the queue — the next turns answer these, then the last again. */
  answer(...answers: string[]): void {
    this.script.splice(0, this.script.length, ...answers);
  }

  override async chat(request: AiChatRequest): Promise<AiChatResponse> {
    const response = await super.chat(request);
    const next = this.script.length > 1 ? this.script.shift() : this.script[0];
    return { ...response, text: next ?? response.text };
  }
}

export const turnJson = (turn: Record<string, unknown>): string => JSON.stringify(turn);
