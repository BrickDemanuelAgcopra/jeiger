/**
 * A controller that exists only under test, mounted alongside the real
 * `AppModule` so the global pipe, filter, guards and versioning under test are
 * the ones `createApp` actually installs.
 *
 * It exists because `apps/api` has no domain endpoints yet: the acceptance
 * criteria for TASK-004 ("an unknown DTO field returns 400 with fieldErrors",
 * deny-by-default auth) are properties of the *cross-cutting configuration*,
 * and something has to be routed through it to observe them. Every domain
 * module from P07 on inherits exactly this behaviour.
 */

import { Body, Controller, Get, Module, Post } from '@nestjs/common';
import { IsEmail, IsInt, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

import { AppModule } from '../../src/app.module.js';
import { Public } from '../../src/common/decorators/public.decorator.js';

class ProbeParticipantDto {
  @IsString()
  name!: string;

  /** Mirrors the cost-share share percentage the apportionment form posts. */
  @IsInt()
  @Min(0)
  @Max(100)
  sharePct!: number;
}

class ProbeDto {
  @IsEmail()
  email!: string;

  @ValidateNested({ each: true })
  @Type(() => ProbeParticipantDto)
  participants!: ProbeParticipantDto[];
}

@Controller({ path: 'probe', version: '1' })
export class ProbeController {
  @Public()
  @Post('echo')
  echo(@Body() body: ProbeDto): { ok: true; email: string } {
    return { ok: true, email: body.email };
  }

  /** No `@Public()`: the global guard must refuse this. */
  @Get('protected')
  protectedRoute(): { ok: true } {
    return { ok: true };
  }

  @Public()
  @Get('boom')
  boom(): never {
    // An error the filter has no mapping for: the response must not disclose it.
    throw new Error('leaky internal detail: connection string postgres://user:pw@host');
  }
}

@Module({ imports: [AppModule], controllers: [ProbeController] })
export class ProbeAppModule {}
