/**
 * Request bodies for inbox automation (TASK-332 · `INB-2`).
 *
 * The settings travel as **one document under `settings`**, validated by the
 * contracts' strict schema in the controller: it is a small tree (two lines
 * and a list of steps), and a class per level would restate that schema and
 * then hand it a class-transformer instance its strictness refuses (TASK-196).
 * The pipe checks it is an object; the schema checks what is in it.
 */

import { ApiProperty } from '@nestjs/swagger';
import { IsObject, IsString, Length } from 'class-validator';

export class InboxAutomationBodyDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      '`{ instantReply: { enabled, body }, away: { enabled, body, until }, followUps: [{ afterHours, body }] }`.',
  })
  @IsObject()
  settings!: Record<string, unknown>;
}

export class SavedReplyBodyDto {
  @ApiProperty({ minLength: 1, maxLength: 80 })
  @IsString()
  @Length(1, 80)
  title!: string;

  @ApiProperty({ minLength: 1, maxLength: 2000 })
  @IsString()
  @Length(1, 2000)
  body!: string;
}
