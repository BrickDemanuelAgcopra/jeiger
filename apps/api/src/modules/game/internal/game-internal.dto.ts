/** What `apps/game` sends and receives on the internal routes (P58). */

import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class RoomJoinDto {
  @ApiProperty({ description: 'The room JWT the client presented.' })
  @IsString()
  @MinLength(20)
  token!: string;
}

export class RoomJoinResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ format: 'uuid' }) gameId!: string;
  @ApiProperty({ description: 'challenger or challengee.' }) seat!: string;
  @ApiProperty() state!: string;
  @ApiProperty() bestOf!: number;
  @ApiProperty() currentCycle!: number;
}
