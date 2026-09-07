/**
 * `modules/identity` — accounts, credentials, sessions (`AUTH-1` email path,
 * `AUTH-3`).
 *
 * `@Global()` for the reason `ConfigModule`, `FlagsModule` and
 * `NotificationModule` are, and more strongly than any of them: the global
 * `JwtAuthGuard` runs on *every* request, so `IdentityService` has to be
 * resolvable from `AppModule`'s provider list without `AppModule` importing a
 * domain module's internals. Every other module reaches identity through
 * `request.user`, which the guard puts there — none of them injects anything
 * from this folder at all.
 *
 * It exports the *port*, not the stores. `IdentityService` answers "who is this
 * token" and nothing else; `UserStore`, `SessionService` and the two token
 * services stay inside, because a module that could read `users` would
 * eventually decrypt an address or trust a session row it did not verify.
 * CLAUDE.md, Backend: modules communicate through service interfaces, never
 * another module's repository.
 *
 * **Placed after `NotificationModule` in `app.module.ts`.** It triggers four
 * templates through `NotificationsService`, and both that module and
 * `ConfigModule` (for `ConfigStore`) are `@Global()`, so this one imports
 * neither — the same arrangement one layer down.
 *
 * `KeyMaterial` reads the mounted key files in `onModuleInit` and throws if any
 * is missing or malformed, so a misconfigured deployment fails at boot rather
 * than on its first registration. That is the one thing here that is allowed to
 * stop the process: CLAUDE.md's "boot never depends on a store being reachable"
 * is about *stores*, and a signing key that is not on disk is not a transient
 * outage — it is a deployment that can never work.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthController } from './auth.controller.js';
import { AuthResponseFactory } from './auth-response.factory.js';
import { AuthenticationService } from './authentication.service.js';
import { BlindIndex } from './crypto/blind-index.js';
import { KeyMaterial } from './crypto/key-material.js';
import { PasswordHasher } from './crypto/password-hasher.js';
import { PiiCipher } from './crypto/pii-cipher.js';
import { RequestFingerprint } from './crypto/request-fingerprint.js';
import { EmailVerificationService } from './email-verification.service.js';
import { RefreshToken } from './entities/refresh-token.entity.js';
import { UserCredential } from './entities/user-credential.entity.js';
import { UserDevice } from './entities/user-device.entity.js';
import { UserSession } from './entities/user-session.entity.js';
import { UserToken } from './entities/user-token.entity.js';
import { User } from './entities/user.entity.js';
import { IdentityNotifications } from './identity-notifications.service.js';
import { IdentityService } from './identity.service.js';
import { PasswordService } from './password.service.js';
import { RegistrationService } from './registration.service.js';
import { RevocationCache } from './session/revocation-cache.js';
import { SessionService } from './session/session.service.js';
import { SessionsController } from './sessions.controller.js';
import { AccessTokenService } from './tokens/access-token.service.js';
import { SingleUseTokenService } from './tokens/single-use-token.service.js';
import { UserStore } from './user-store.service.js';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      UserCredential,
      UserDevice,
      UserSession,
      RefreshToken,
      UserToken,
    ]),
  ],
  controllers: [AuthController, SessionsController],
  providers: [
    KeyMaterial,
    PiiCipher,
    BlindIndex,
    RequestFingerprint,
    PasswordHasher,
    AccessTokenService,
    SingleUseTokenService,
    RevocationCache,
    SessionService,
    UserStore,
    AuthResponseFactory,
    IdentityNotifications,
    RegistrationService,
    AuthenticationService,
    EmailVerificationService,
    PasswordService,
    IdentityService,
  ],
  exports: [IdentityService],
})
export class IdentityModule {}
