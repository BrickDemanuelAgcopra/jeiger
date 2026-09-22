/**
 * Request and response shapes for the automated-detection console (`TS-3`,
 * P85b · TASK-085b; feature map §31 row 4, §40 T&S ▸ Spam/Fraud/Deception).
 *
 * **Nothing here can take an action.** The console reads what the detectors
 * found, says whether a finding was right, and writes a model version. Acting
 * on a subject is `AdminCasesController`'s, behind the queue permission the
 * case's own desk requires — the P55 rule about a console that would otherwise
 * be a transition with no honest actor.
 *
 * **A filter is a narrowing, not an authorisation.** `permission.case.read`
 * opens this console, and it is the same key that opens the case queue the
 * findings land in; a detection is a case waiting to be opened, so a reader who
 * may see one may see the other.
 *
 * **No detection response carries the text that was scored.** The quotation a
 * model returned is on the policy finding beside the queue item, under the
 * owning module's own retention; `trust_detections.detail` is numbers and the
 * threshold, and that is all this console ever shows.
 */

import {
  DETECTION_VERDICTS,
  TRUST_DETECTORS,
  CASE_ENTITY_TYPES,
  type CaseEntityType,
  type DetectionVerdict,
  type TrustDetector,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';

import { TrustPageQueryDto } from './trust.dto.js';

/**
 * A repeated query parameter arrives as a string when there is one of it —
 * P55's first-real-run lesson, and the reason every array filter in this
 * repository carries this `@Transform`.
 */
const toArray = ({ value }: { value: unknown }): unknown =>
  value === undefined || Array.isArray(value) ? value : [value];

const toBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

export class DetectionListQueryDto extends TrustPageQueryDto {
  @ApiPropertyOptional({ enum: TRUST_DETECTORS, isArray: true })
  @IsOptional()
  @Transform(toArray)
  @IsIn(TRUST_DETECTORS, { each: true })
  detector?: TrustDetector[];

  @ApiPropertyOptional({ enum: CASE_ENTITY_TYPES })
  @IsOptional()
  @IsIn(CASE_ENTITY_TYPES)
  entityType?: CaseEntityType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  entityId?: string;

  @ApiPropertyOptional({
    description:
      'true: only findings that opened a case. false: only findings that did not — either the score reached the flag threshold alone, or the filing failed and said so.',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsIn([true, false])
  filed?: boolean;

  @ApiPropertyOptional({ enum: DETECTION_VERDICTS })
  @IsOptional()
  @IsIn(DETECTION_VERDICTS)
  verdict?: DetectionVerdict;
}

/**
 * A path id, validated before it reaches a `uuid` column.
 *
 * `AdminCasesController` does the same, and for the reason a missing one
 * produces: PostgreSQL answers `22P02 invalid input syntax for type uuid`,
 * which surfaces as a **500** for what is plainly a client's typo.
 */
export class DetectionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  detectionId!: string;
}

export class DetectionModelVersionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

export class DetectionFeedbackDto {
  @ApiProperty({ enum: DETECTION_VERDICTS })
  @IsIn(DETECTION_VERDICTS)
  verdict!: DetectionVerdict;

  @ApiPropertyOptional({
    maxLength: 1000,
    description:
      'Why, for the next person tuning this threshold. Optional and never rendered as HTML.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 1000)
  note?: string;
}

export class DetectionModelVersionDto {
  @ApiProperty({
    type: Object,
    description:
      'The parameters, parsed with the key’s own schema. A body that does not parse is a 400 rather than a version nobody notices is broken.',
  })
  @IsObject()
  params!: Record<string, unknown>;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @Length(1, 2000)
  notes?: string;
}

export class DetectionTallyQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 365, default: 30 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === undefined ? value : Number(value)))
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;
}

/* ------------------------------------------------------------- responses */

export class DetectionFeedbackResponse {
  @ApiProperty({ enum: DETECTION_VERDICTS })
  verdict!: DetectionVerdict;

  @ApiProperty()
  source!: string;

  @ApiProperty({ nullable: true, type: String })
  note!: string | null;

  @ApiProperty()
  at!: string;
}

export class DetectionResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: TRUST_DETECTORS })
  detector!: TrustDetector;

  @ApiProperty()
  entityType!: string;

  @ApiProperty({ format: 'uuid' })
  entityId!: string;

  @ApiProperty({ description: 'The UTC day. One finding per detector per subject per day.' })
  foundOn!: string;

  @ApiProperty()
  score!: number;

  @ApiProperty({ description: 'The number in force when the finding was made, not the live one.' })
  threshold!: number;

  @ApiProperty()
  detail!: string;

  @ApiProperty({ nullable: true, type: String })
  surface!: string | null;

  @ApiProperty({ nullable: true, type: String })
  modelKey!: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Null: no version was written and the catalogued default scored this.',
  })
  modelVersion!: number | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Null: recorded and not filed — either only the flag threshold was reached, or the filing failed.',
  })
  caseId!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ nullable: true, type: DetectionFeedbackResponse })
  feedback!: DetectionFeedbackResponse | null;
}

export class DetectionPageResponse {
  @ApiProperty({ type: [DetectionResponse] })
  items!: DetectionResponse[];

  @ApiProperty()
  total!: number;
}

export class DetectorTallyResponse {
  @ApiProperty({ enum: TRUST_DETECTORS })
  detector!: TrustDetector;

  @ApiProperty()
  detections!: number;

  @ApiProperty()
  filed!: number;

  @ApiProperty()
  falsePositives!: number;

  @ApiProperty()
  truePositives!: number;

  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'False positives over the findings a person judged. Null when nobody has judged any — an unmeasured detector reports nothing rather than a reassuring zero.',
  })
  falsePositiveRate!: number | null;
}

export class DetectorDashboardResponse {
  @ApiProperty({ type: [DetectorTallyResponse] })
  detectors!: DetectorTallyResponse[];

  @ApiProperty({ description: 'The window, in days, the counts cover.' })
  days!: number;

  @ApiProperty({
    type: Object,
    description:
      'The live `trust.detector_thresholds`, so the console shows the numbers the counts were produced under. Read-only here: the editor is Settings, which owns every config row.',
  })
  thresholds!: Record<string, number>;

  @ApiProperty({ type: Object })
  flagThresholds!: Record<string, number>;
}

export class DetectionModelResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  key!: string;

  @ApiProperty()
  version!: number;

  @ApiProperty({ type: Object })
  params!: unknown;

  @ApiProperty({ nullable: true, type: String })
  notes!: string | null;

  @ApiProperty()
  active!: boolean;

  @ApiProperty()
  createdAt!: string;
}

export class DetectionModelHistoryResponse {
  @ApiProperty()
  key!: string;

  @ApiProperty({ type: [DetectionModelResponse] })
  versions!: DetectionModelResponse[];

  @ApiProperty({
    type: Object,
    description:
      'The parameters in force when no version is active — the catalogued default. A console starts from these rather than from an empty form.',
  })
  catalogued!: unknown;
}
