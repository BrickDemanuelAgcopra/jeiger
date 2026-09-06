/**
 * Opt a route out of the global authentication guard.
 *
 * Authentication is deny-by-default (CLAUDE.md, Security): the guard is global
 * and a route is only reachable unauthenticated if it says so here. That is the
 * right way round — forgetting `@Public()` produces a 401 someone notices in
 * five minutes, whereas forgetting an `@Auth()` on an opt-in scheme produces an
 * open endpoint nobody notices at all.
 */

import { SetMetadata, type CustomDecorator } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'jeiger:isPublic';

export const Public = (): CustomDecorator<string> => SetMetadata(IS_PUBLIC_KEY, true);
