/**
 * The Q&A surface's request and response shapes (P83a · `QA-1`).
 *
 * The bodies are bounded by the **ceilings** (`QA_QUESTION_CEILING`,
 * `QA_ANSWER_CEILING`) rather than by `qa.limits`: a DTO is a static contract
 * and an operator's limit is a config row read per request, so the service
 * enforces the second and this refuses only what no configuration could ever
 * permit. `REVIEW_TEXT_CEILING`'s arrangement.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import {
  MAX_PAGE_SIZE,
  QA_ANSWER_CEILING,
  QA_QUESTION_CEILING,
  QA_SORTS,
  type QaAiAnswer,
  type QaCitation,
  type QaQuestion,
  type QaRules,
  type QaSort,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ params */

export class BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

export class QuestionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  questionId!: string;
}

export class AnswerIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  answerId!: string;
}

/* ------------------------------------------------------------------ queries */

export class QaListQueryDto {
  /**
   * How each question's **answers** are ordered. Questions themselves are
   * always newest first: a question list is a page somebody scrolls once, and
   * the vote that would rank it does not exist (PRD §12 q559).
   */
  @ApiPropertyOptional({
    enum: QA_SORTS,
    default: 'helpful',
    description: 'How each question’s answers are ordered. Questions are always newest first.',
  })
  @IsOptional()
  @IsIn(QA_SORTS)
  sort?: QaSort;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/* ------------------------------------------------------------------ bodies */

export class AskQuestionDto {
  @ApiProperty({ maxLength: QA_QUESTION_CEILING })
  @IsString()
  @MaxLength(QA_QUESTION_CEILING)
  body!: string;
}

export class WriteAnswerDto {
  @ApiProperty({ maxLength: QA_ANSWER_CEILING })
  @IsString()
  @MaxLength(QA_ANSWER_CEILING)
  body!: string;
}

export class VoteHelpfulDto {
  @ApiProperty({ description: 'True to mark it helpful, false to withdraw the vote.' })
  @IsIn([true, false])
  helpful!: boolean;
}

export class ReportQaDto {
  @ApiProperty({ maxLength: 120, description: 'A `report_reasons` catalogue key.' })
  @IsString()
  @MaxLength(120)
  reason!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class AskAiDto {
  @ApiProperty({ maxLength: QA_QUESTION_CEILING })
  @IsString()
  @MaxLength(QA_QUESTION_CEILING)
  question!: string;
}

/* --------------------------------------------------------------- responses */

/** Swagger-only: the wire shapes are `@jeiger/contracts`'. */
export class QaQuestionResponse implements QaQuestion {
  @ApiProperty() id!: QaQuestion['id'];
  @ApiProperty() businessId!: QaQuestion['businessId'];
  @ApiProperty({ nullable: true, type: Object }) author!: QaQuestion['author'];
  @ApiProperty({ nullable: true, type: String }) body!: QaQuestion['body'];
  @ApiProperty() status!: QaQuestion['status'];
  @ApiProperty() answerCount!: number;
  @ApiProperty() followedByViewer!: boolean;
  @ApiProperty() canEdit!: boolean;
  @ApiProperty() canDelete!: boolean;
  @ApiProperty() canModerate!: boolean;
  @ApiProperty() canAnswer!: boolean;
  @ApiProperty({ nullable: true, type: String }) editedAt!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ type: [Object] }) answers!: QaQuestion['answers'];
}

export class QaQuestionPageResponse {
  @ApiProperty({ type: [QaQuestionResponse] }) items!: QaQuestion[];
  @ApiProperty() total!: number;
  @ApiProperty() hasMore!: boolean;
}

export class QaRulesResponse implements QaRules {
  @ApiProperty({
    description:
      'Whether this caller may ask — the category allows Q&A and there is a session. ' +
      'Reads never require the category, so this is false on a listing that still lists questions.',
  })
  canAsk!: boolean;

  @ApiProperty({
    minimum: 1,
    maximum: QA_QUESTION_CEILING,
    description: '`qa.limits.questionMax`.',
  })
  questionMax!: number;

  @ApiProperty({ minimum: 1, maximum: QA_ANSWER_CEILING, description: '`qa.limits.answerMax`.' })
  answerMax!: number;
}

export class HelpfulCountResponse {
  @ApiProperty({ minimum: 0 }) helpfulCount!: number;
}

export class QaReportResponse {
  @ApiProperty({ format: 'uuid' }) caseId!: string;
}

export class QaAiAnswerResponse implements QaAiAnswer {
  @ApiProperty({ description: 'False whenever no grounded answer could be produced.' })
  available!: boolean;

  @ApiProperty({ nullable: true, type: String }) answer!: string | null;
  @ApiProperty({ type: [Object] }) citations!: QaCitation[];
}
