/**
 * TASK-211 · `RPS-5`: the bodies and the answer of the "who pays" routes. The
 * shapes are `@jeiger/contracts`' `rpsPayment*Schema`, restated for
 * class-validator and Swagger.
 */

import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsInt, Max, Min } from 'class-validator';
import {
  RPS_MIN_LOSER_PERCENT,
  RPS_PAYMENT_QUESTION_KINDS,
  RPS_PAYMENT_STAGES,
  type RpsPaymentQuestionKind,
  type RpsPaymentStage,
  type RpsPaymentView,
} from '@jeiger/contracts';

export class RpsPaymentConfirmDto {
  @ApiProperty({ description: 'Yes, I will pay this split — or No.' })
  @IsBoolean()
  pay!: boolean;
}

export class RpsPaymentSplitDto {
  @ApiProperty({
    minimum: RPS_MIN_LOSER_PERCENT,
    maximum: 100,
    description: 'The share the person who lost pays: one of `costshare.pct_steps`, 50 and up.',
  })
  @IsInt()
  @Min(RPS_MIN_LOSER_PERCENT)
  @Max(100)
  loserPct!: number;
}

export class RpsPaymentViewResponse implements RpsPaymentView {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: RPS_PAYMENT_STAGES }) stage!: RpsPaymentStage;
  @ApiProperty({ enum: RPS_PAYMENT_QUESTION_KINDS, nullable: true, type: String })
  kind!: RpsPaymentQuestionKind | null;
  @ApiProperty({ nullable: true, type: Boolean }) lost!: boolean | null;
  @ApiProperty({ nullable: true, type: Number }) loserPct!: number | null;
  @ApiProperty({ type: [Number] }) splitSteps!: number[];
  @ApiProperty() canCancel!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) expiresAt!: string | null;
}
