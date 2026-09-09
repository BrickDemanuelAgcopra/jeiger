/**
 * Request and response shapes for the Spotify integration (`PROF-2`).
 *
 * Nothing here carries a token, in either direction, and that is the shape
 * enforcing the decision rather than a rule somebody has to remember: the
 * request carries an authorization code and the `state` that proves the flow
 * was started by this account, and the responses carry a URL, a timestamp and
 * a count.
 */

import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, Length } from 'class-validator';

export class SpotifyConnectDto {
  @ApiProperty({ description: 'The `code` Spotify put on the callback URL.' })
  @IsString()
  @Length(1, 1_000)
  code!: string;

  @ApiProperty({
    format: 'uuid',
    description: 'The `state` from `POST /me/profile/spotify/authorize`. Single use, ten minutes.',
  })
  @IsUUID('4')
  state!: string;
}

export class SpotifyStatusResponse {
  @ApiProperty({ description: 'Whether the deployment has the integration configured.' })
  available!: boolean;

  @ApiProperty({ nullable: true, description: 'When the artist list was last read.' })
  connectedAt!: string | null;
}

export class SpotifyAuthorizeResponse {
  @ApiProperty({ description: 'Where to send the user. Built server-side so the scopes are ours.' })
  url!: string;

  @ApiProperty({ format: 'uuid' })
  state!: string;
}

export class SpotifyConnectResultResponse {
  @ApiProperty({ description: 'How many artists were stored. Zero is a real answer.' })
  artistCount!: number;
}
