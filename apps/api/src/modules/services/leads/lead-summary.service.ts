/**
 * `INB-1`'s "AI lead summary" (P84b · `AI-1`; feature map §24; ADR-097).
 *
 * One line at the head of a quote request in the business inbox — what the job
 * is, when it is wanted, roughly what it is worth — so a tradesperson with
 * eleven unread leads can decide which to open. It is written into
 * `conversations.ai_summary`, the column P24 created for exactly this and left
 * empty, and it is written by a **job**: nobody is waiting on it, and the
 * consumer who sent the project must not wait on a vendor to find out their
 * request went through.
 *
 * ## Nothing new is disclosed
 *
 * The grounding is `ProjectCore` — the project **as the business already sees
 * it** (PRD §12 q526): the title, the description, the timing, the budget
 * band, the location *label* the consumer chose to give, and the questionnaire
 * answers with the question labels that give them meaning. Never the
 * consumer's name, never their account, never the project's coordinates —
 * `ServiceLead` has carried none of those since P80, and this reads the lead's
 * view rather than the row for that reason.
 *
 * ## This one is free prose, and says so
 *
 * Every other output in this family is picked from tags, because an invented
 * venue or dish on a public page reads exactly like a real one. A summary of a
 * project cannot be: there is nothing to pick from. What makes it safe is
 * where it sits — **beside its source**, at the head of a thread whose "open
 * the lead to read the details" line is one click from the whole project — so
 * it is a reading aid rather than a claim, and a business that acts on a
 * misreading finds out before it quotes. It is still parsed from JSON rather
 * than accepted as prose, so "Sure! Here is a summary:" is a refusal, and it
 * is bounded and never truncated.
 *
 * ## A failure is silence
 *
 * No summary, and the inbox renders the thread exactly as it did before this
 * existed. Nothing is retried in a way a person would notice and nothing is
 * logged that contains the project's words (ADR-034 §9).
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  LEAD_SUMMARY_MAX,
  parseLeadSummary,
  type ServiceAnswerValue,
  type ServiceQuestion,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  BUSINESS_THREADS,
  type BusinessThreadsPort,
} from '../../social/inbox/business-threads.port.js';
import type { ServiceProjectRow } from '../entities/services.entities.js';
import { ServicesStore } from '../services.store.js';

/** What one job did, for the log and for the tests. */
export type LeadSummaryOutcome = 'written' | 'unavailable' | 'no_thread' | 'gone';

@Injectable()
export class LeadSummaryService {
  private readonly logger = new Logger(LeadSummaryService.name);

  constructor(
    private readonly store: ServicesStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    /*
     * Optional for `QaRagService`'s reason: a composition root may build
     * `ServicesModule` without `AiModule`, and an absent engine is "no
     * summary" rather than a process that will not start.
     */
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
    @Optional()
    @Inject(BUSINESS_THREADS)
    private readonly threads: BusinessThreadsPort | null = null,
  ) {}

  /**
   * Summarise one lead's project into its thread.
   *
   * Every precondition is re-asked here rather than trusted from whatever
   * enqueued the job: a message can arrive late, and by the time it does the
   * lead may have been declined, its thread may have opened, or an operator
   * may have turned the feature off.
   */
  async summarise(leadId: string): Promise<LeadSummaryOutcome> {
    const lead = await this.store.findLead(leadId);
    if (lead === null) return 'gone';
    if (lead.conversationId === null) return 'no_thread';

    const project = await this.store.findProject(lead.projectId);
    if (project === null) return 'gone';

    const region = project.region;
    const scope = region === null ? {} : { region };

    const on = await this.flags.isOn(
      'ai_lead_summaries',
      region === null ? {} : { country: region },
    );
    if (!on) return 'unavailable';
    if (this.ai === null || this.threads === null) return 'unavailable';
    if (!(await this.ai.isEnabled())) return 'unavailable';

    const [promptKey, timeoutMs] = await Promise.all([
      this.config.get('services.lead_summary_prompt_key', scope),
      this.config.get('services.lead_summary_timeout_ms', scope),
    ]);

    // No account: this is a job, and the prompt carries no feature key for the
    // reason `ai.port.ts`'s `AiGateKey` gives. The *region* is still passed,
    // because a geo rule and a regional model choice are both real.
    const context: AiCallContext = region === null ? {} : { country: region };

    const completion = await this.run(
      promptKey,
      { project: renderProject(project), max: String(LEAD_SUMMARY_MAX) },
      context,
      timeoutMs,
    );
    if (completion === null) return 'unavailable';

    const summary = parseLeadSummary(completion);
    if (summary === null) {
      // Never the completion and never the project — ADR-034 §9.
      this.logger.debug(`The lead summariser answered ${leadId} unusably`);
      return 'unavailable';
    }

    await this.threads.setAiSummary(lead.conversationId, summary);
    return 'written';
  }

  /** The `BusinessDigestService` idiom; see its header for why the bound is twice. */
  private async run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
    timeoutMs: number,
  ): Promise<string | null> {
    if (this.ai === null) return null;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });

    const call = this.ai.run(promptKey, variables, context, { timeoutMs });
    call.catch(() => undefined);

    try {
      return await Promise.race([call.then((answer) => answer.text).catch(() => null), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

/**
 * The project as the business already reads it, as one block of text.
 *
 * Field by field rather than as JSON, because a model given a JSON object
 * spends its attention on the shape; and label by label rather than by
 * question key, because `roof_pitch_v2` means nothing and "How steep is the
 * roof?" means everything. The questions are the ones frozen **on the
 * project** (P80), so a questionnaire edited since is not applied to an answer
 * written before it.
 */
function renderProject(project: ServiceProjectRow): string {
  const lines: string[] = [`Job: ${project.title}`, project.description];

  if (project.timing !== null) lines.push(`Timing: ${project.timing}`);
  if (project.desiredDate !== null) lines.push(`Wanted on: ${String(project.desiredDate)}`);
  if (project.locationLabel !== null) lines.push(`Where: ${project.locationLabel}`);

  const budget = budgetLine(project);
  if (budget !== null) lines.push(budget);

  const questions = project.questions as readonly ServiceQuestion[];
  const answers = project.answers as Readonly<Record<string, ServiceAnswerValue>>;
  for (const question of questions) {
    const answer = answers[question.key];
    if (answer === undefined) continue;
    const rendered = renderAnswer(answer, question);
    if (rendered.length > 0) lines.push(`${question.label}: ${rendered}`);
  }

  if (project.photoMediaIds.length > 0) {
    // A count, never an id and never an image: this prompt is text only, and a
    // uuid in it is a token spent on something no model can look at.
    lines.push(`Photos attached: ${String(project.photoMediaIds.length)}`);
  }

  return lines.join('\n');
}

function budgetLine(project: ServiceProjectRow): string | null {
  if (project.budgetCurrency === null) return null;
  const min = project.budgetMinMinor === null ? null : Number(project.budgetMinMinor) / 100;
  const max = project.budgetMaxMinor === null ? null : Number(project.budgetMaxMinor) / 100;
  if (min === null && max === null) return null;

  const currency = project.budgetCurrency;
  if (min !== null && max !== null) return `Budget: ${String(min)}–${String(max)} ${currency}`;
  return min === null
    ? `Budget: up to ${String(max)} ${currency}`
    : `Budget: from ${String(min)} ${currency}`;
}

/** A choice answer becomes its option's label, for `renderProject`'s reason. */
function renderAnswer(answer: ServiceAnswerValue, question: ServiceQuestion): string {
  const labelOf = (key: string): string =>
    question.options?.find((option) => option.key === key)?.label ?? key;

  if (Array.isArray(answer)) return answer.map(labelOf).join(', ');
  if (typeof answer === 'boolean') return answer ? 'yes' : 'no';
  if (typeof answer === 'number') return String(answer);
  return question.options === null ? answer : labelOf(answer);
}
