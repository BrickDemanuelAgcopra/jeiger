/**
 * `modules/identity` — accounts, credentials, sessions, second factors and the
 * `AUTH-6` data rights.
 *
 * `@Global()` for the reason `ConfigModule`, `FlagsModule` and
 * `NotificationModule` are, and more strongly than any of them: the global
 * `JwtAuthGuard` runs on *every* request, so `IdentityService` has to be
 * resolvable from `AppModule`'s provider list without `AppModule` importing a
 * domain module's internals. Every other module reaches identity through
 * `request.user`, which the guard puts there — none of them injects anything
 * from this folder at all.
 *
 * It exports *ports*, not stores. `IdentityService` answers "who is this token"
 * and nothing else; `UserStore`, `SessionService`, the OTP and MFA services and
 * the token services stay inside, because a module that could read `users`
 * would eventually decrypt an address or trust a session row it did not verify.
 * CLAUDE.md, Backend: modules communicate through service interfaces, never
 * another module's repository.
 *
 * P11 added a second export, and only because the composition root needs it:
 * `CaptchaService` (`AUTH-4`) answers "was the bot check satisfied", and the
 * global `CaptchaGuard` behind `@RequiresCaptcha()` is registered as an
 * `APP_GUARD` in `app.module.ts` — so it resolves from *that* module's
 * injector, exactly as `JwtAuthGuard` resolves `IdentityService`. It reaches no
 * account data: its whole surface is a config lookup and an HTTP POST to a
 * vendor.
 *
 * **`forRoot({ processors })` is the split between two deployables** (P12), and
 * it is the same arrangement `NotificationModule` uses one layer down. PDD §16
 * makes `api-worker` a deployable of its own, and CLAUDE.md's background-work
 * list puts the "28-day soft-delete → hard erasure" sweep there:
 *
 *  - `AppModule` imports it with `processors: false` — the services and the
 *    controllers, where `DataRequestService` and `DeletionService` only
 *    *enqueue*;
 *  - `ApiWorkerModule` imports it with `processors: true` — the same graph plus
 *    the two `@Processor()` classes, the `BullModule.registerQueue` that makes
 *    them run, and `ErasureScheduler`, which registers the nightly pattern.
 *
 * That `registerQueue` is load-bearing and easy to miss: `BullModule.forRootAsync`
 * registers only the *shared configuration*, while `registerQueue` is what pulls
 * in the explorer that discovers `@Processor()` classes and constructs a BullMQ
 * `Worker` for each. Without it the processors are ordinary providers, every job
 * stays `waiting` forever, and nothing says so.
 *
 * **The controllers are registered in both**, and that is deliberate rather
 * than an oversight: `NestFactory.createApplicationContext` binds no HTTP
 * server, so a worker instantiates the classes and serves nothing — while
 * splitting the list would mean two arrays that have to be kept in step by
 * hand, and the failure mode of getting that wrong is a route that quietly
 * disappears from `api-core`.
 *
 * **Placed after `NotificationModule` in `app.module.ts`.** It triggers seven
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

import { BullModule } from '@nestjs/bullmq';
import { Global, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminDataRequestsController } from './account/admin-data-requests.controller.js';
import { AccountExportService } from './account/account-export.service.js';
import { DataRequestService } from './account/data-request.service.js';
import { DeletionService } from './account/deletion.service.js';
import { EmailChangeService } from './account/email-change.service.js';
import { ErasureScheduler } from './account/erasure-scheduler.js';
import { ErasureService } from './account/erasure.service.js';
import { MeAccountController } from './account/me-account.controller.js';
import { MeCountryHintsController } from './me-country-hints.controller.js';
import { DataExportProcessor } from './account/processors/data-export.processor.js';
import { ErasureProcessor } from './account/processors/erasure.processor.js';
import { ActivityTrailService } from './activity/activity-trail.service.js';
import { MeActivityController } from './activity/me-activity.controller.js';
import { AdminUsersController } from './admin/admin-users.controller.js';
import { AdminUsersService } from './admin/admin-users.service.js';
import { IdentitySupportContributor } from './admin/identity-support.contributor.js';
import { TrustEnforcementListener } from './admin/trust-enforcement.listener.js';
import { ImpersonationService } from './admin/impersonation.service.js';
import { MeImpersonationController } from './admin/me-impersonation.controller.js';
import { AuthController } from './auth.controller.js';
import { CaptchaGuard } from './captcha/captcha.guard.js';
import { CaptchaService } from './captcha/captcha.service.js';
import { AuthResponseFactory } from './auth-response.factory.js';
import { AuthenticationService } from './authentication.service.js';
import { BlindIndex } from './crypto/blind-index.js';
import { CONTACT_VAULT } from './crypto/contact-vault.port.js';
import { EMAIL_CHALLENGE } from './otp/email-challenge.port.js';
import { EmailChallengeService } from './otp/email-challenge.service.js';
import { CREDENTIAL_VAULT } from './crypto/credential-vault.port.js';
import { ROOM_TOKENS } from './tokens/room-token.port.js';
import { ACCOUNT_CONTACTS } from './account/account-contacts.port.js';
import { HOME_BRANDS } from './account/home-brands.port.js';
import { HomeBrandsProvider } from './account/home-brands.provider.js';
import { AccountContactsProvider } from './account/account-contacts.provider.js';
import { ACCOUNT_SIGNALS } from './account/account-signals.port.js';
import { ACCOUNT_STANDING } from './account/account-standing.port.js';
import { ACCOUNT_EMAIL_PROOF } from './account/account-email-proof.port.js';
import { AccountEmailProofProvider } from './account/account-email-proof.provider.js';
import { AccountStandingProvider } from './account/account-standing.provider.js';
import { AccountSignalsProvider } from './account/account-signals.provider.js';
import { RoomTokenService } from './tokens/room-token.service.js';
import { CredentialVaultService } from './crypto/credential-vault.service.js';
import { ContactVaultService } from './crypto/contact-vault.service.js';
import { KeyMaterial } from './crypto/key-material.js';
import { BREACHED_PASSWORD_CHECK, PwnedPasswordsChecker } from './crypto/breached-passwords.js';
import { PasswordHasher } from './crypto/password-hasher.js';
import { PiiCipher } from './crypto/pii-cipher.js';
import { RequestFingerprint } from './crypto/request-fingerprint.js';
import { EmailVerificationService } from './email-verification.service.js';
import { DataRequest } from './entities/data-request.entity.js';
import { UserIdentity } from './entities/user-identity.entity.js';
import { RefreshToken } from './entities/refresh-token.entity.js';
import { UserCredential } from './entities/user-credential.entity.js';
import { UserDevice } from './entities/user-device.entity.js';
import { UserPasskey } from './entities/user-passkey.entity.js';
import { UserRecoveryCode } from './entities/user-recovery-code.entity.js';
import { UserSession } from './entities/user-session.entity.js';
import { UserToken } from './entities/user-token.entity.js';
import { UserTotp } from './entities/user-totp.entity.js';
import { User } from './entities/user.entity.js';
import { IdentityEvents } from './identity.events.js';
import { IdentityNotifications } from './identity-notifications.service.js';
import { MemberSinceContributor } from './activity/member-since.contributor.js';
import { IdentityService } from './identity.service.js';
import { MeMfaController } from './mfa/me-mfa.controller.js';
import { MfaChallengeStore } from './mfa/mfa-challenge.store.js';
import { MfaController } from './mfa/mfa.controller.js';
import { MfaService } from './mfa/mfa.service.js';
import { PasskeyService } from './mfa/passkey.service.js';
import { RecoveryCodesService } from './mfa/recovery-codes.service.js';
import { TotpService } from './mfa/totp.service.js';
import { WebAuthnRelyingParty } from './mfa/webauthn-relying-party.js';
import { OtpService } from './otp/otp.service.js';
import { OtpStore } from './otp/otp-store.js';
import { OtpThrottle } from './otp/otp-throttle.js';
import { IdentityLinkStore } from './oauth/identity-link.store.js';
import { OauthController } from './oauth/oauth.controller.js';
import { OauthProviderRegistry } from './oauth/oauth-provider.registry.js';
import { OauthService } from './oauth/oauth.service.js';
import { OauthStateStore } from './oauth/oauth-state.store.js';
import { OIDC_CLIENT } from './oauth/oidc.types.js';
import { OpenIdClientAdapter } from './oauth/openid-client.adapter.js';
import { PasswordService } from './password.service.js';
import { PhoneController } from './phone.controller.js';
import { PhoneService } from './phone.service.js';
import { RegistrationAvailability } from './registration-availability.service.js';
import { RegistrationService } from './registration.service.js';
import { RevocationCache } from './session/revocation-cache.js';
import { SessionService } from './session/session.service.js';
import { SessionsController } from './sessions.controller.js';
import { AccessTokenService } from './tokens/access-token.service.js';
import { SingleUseTokenService } from './tokens/single-use-token.service.js';
import { UserStore } from './user-store.service.js';
import { IdentityStagingSeedContributor } from './staging-seed.contributor.js';
import { IdentityAnalyticsSource } from './analytics/identity-analytics.source.js';

/** The two queues this module drains, and therefore what `api-worker` registers. */
export const IDENTITY_QUEUE_NAMES = ['erasure', 'data-export'] as const;

/** The classes only the worker instantiates. */
const PROCESSORS: Provider[] = [ErasureProcessor, DataExportProcessor, ErasureScheduler];

export interface IdentityModuleOptions {
  /**
   * Whether this process *drains* the erasure and export queues, or only
   * enqueues onto them.
   *
   * True in `api-worker`; false in `api-core`, which must not hold two BullMQ
   * workers open — and must not register the nightly schedule for work it does
   * not drain.
   */
  readonly processors: boolean;
}

@Global()
@Module({})
export class IdentityModule {
  static forRoot(options: IdentityModuleOptions): DynamicModule {
    return {
      module: IdentityModule,
      imports: [
        TypeOrmModule.forFeature([
          User,
          UserCredential,
          UserDevice,
          UserSession,
          RefreshToken,
          UserToken,
          UserIdentity,
          UserTotp,
          UserPasskey,
          UserRecoveryCode,
          DataRequest,
        ]),
        // See the header: this is what registers BullModule's explorer, and the
        // explorer is what turns a `@Processor()` provider into a running worker.
        ...(options.processors
          ? [BullModule.registerQueue(...IDENTITY_QUEUE_NAMES.map((name) => ({ name })))]
          : []),
      ],
      controllers: [
        AuthController,
        PhoneController,
        OauthController,
        SessionsController,
        MfaController,
        MeMfaController,
        MeAccountController,
        MeCountryHintsController,
        MeActivityController,
        AdminDataRequestsController,
        AdminUsersController,
        MeImpersonationController,
      ],
      providers: [
        // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
        IdentityAnalyticsSource,
        MemberSinceContributor,
        // P41 · TASK-041a. The staging test accounts, including the first Super
        // Admin — the one grant no sequence of HTTP requests can produce.
        IdentityStagingSeedContributor,
        KeyMaterial,
        PiiCipher,
        BlindIndex,
        // P43 · `EVT-6`. The one exported way to encrypt a contact outside this
        // module, closed over its columns. `PiiCipher` stays unexported.
        ContactVaultService,
        { provide: CONTACT_VAULT, useExisting: ContactVaultService },
        // TASK-173 · `RSVP-7`. A code to an email address, for Meetup share-link guests.
        EmailChallengeService,
        { provide: EMAIL_CHALLENGE, useExisting: EmailChallengeService },
        // P49 · `EVT-8`, `EVT-9`. Zoom and Google Calendar OAuth tokens, closed over their columns.
        CredentialVaultService,
        { provide: CREDENTIAL_VAULT, useExisting: CredentialVaultService },
        // P58 · PDD §9.2's room JWT. A port, because no module injects an
        // identity service and the signing key is this module's.
        RoomTokenService,
        { provide: ROOM_TOKENS, useExisting: RoomTokenService },
        /*
         * P85b · `TS-3`. Device and account facts for the Deception Detector,
         * closed over its answers: numbers, never rows, and never an IP address
         * in any form.
         */
        AccountSignalsProvider,
        { provide: ACCOUNT_SIGNALS, useExisting: AccountSignalsProvider },
        // P90d · verified addresses for the marketing fan-out only (q731, q247).
        AccountContactsProvider,
        { provide: ACCOUNT_CONTACTS, useExisting: AccountContactsProvider },
        // TASK-170 · whether an account id is a live account, for an add by account (#146 review).
        AccountStandingProvider,
        { provide: ACCOUNT_STANDING, useExisting: AccountStandingProvider },
        // TASK-254 · is a typed address the account's own verified one? (BIZ-2: no second link).
        AccountEmailProofProvider,
        { provide: ACCOUNT_EMAIL_PROOF, useExisting: AccountEmailProofProvider },
        // TASK-107b · an account's home brand, for the ledger's brand attribution (ADR-170 §4).
        HomeBrandsProvider,
        { provide: HOME_BRANDS, useExisting: HomeBrandsProvider },
        RequestFingerprint,
        // TASK-109a2 · ASVS 2.1.7 (q180): HIBP k-anonymity, off unless PWNED_PASSWORDS_URL is set.
        { provide: BREACHED_PASSWORD_CHECK, useClass: PwnedPasswordsChecker },
        PasswordHasher,
        AccessTokenService,
        SingleUseTokenService,
        RevocationCache,
        SessionService,
        UserStore,
        AuthResponseFactory,
        // P22 · `AUTH-1`. Publishes `user.registered` from all three creation
        // paths, after each one's transaction commits — see `identity.events.ts`.
        IdentityEvents,
        IdentityNotifications,
        RegistrationAvailability,
        RegistrationService,
        CaptchaService,
        CaptchaGuard,
        OtpStore,
        OtpThrottle,
        OtpService,
        PhoneService,
        OauthProviderRegistry,
        OauthStateStore,
        IdentityLinkStore,
        OpenIdClientAdapter,
        // The port, not the class: `OauthService` depends on `OidcClient` so the
        // linking rules can be tested without a discovery document or a network.
        { provide: OIDC_CLIENT, useExisting: OpenIdClientAdapter },
        OauthService,

        // `AUTH-4`.
        WebAuthnRelyingParty,
        MfaChallengeStore,
        TotpService,
        PasskeyService,
        RecoveryCodesService,
        MfaService,

        // `AUTH-8`, and a dependency of almost everything below it: every
        // security-relevant path in this module records a line.
        ActivityTrailService,

        // `AUTH-3`. Moving an address that already works — see the service
        // header on why it is guarded like an account handover.
        EmailChangeService,

        // `AUTH-6`.
        DeletionService,
        DataRequestService,
        AccountExportService,
        ErasureService,

        // `AUTH-7`. The support console and impersonation live here rather than
        // in `modules/config` because they read and write `users`; the RBAC
        // engine that decides who may call them is `config`'s, and the two meet
        // at `@RequiresPermission()` on the controllers.
        AdminUsersService,
        ImpersonationService,

        /*
         * P25 · `TS-2`, feature map §38.
         *
         * `TrustEnforcementListener` carries a `trust.action` decision onto
         * `users.status`: `modules/trust` may not write that column and this
         * module exports nothing it could call, so the decision travels as a
         * domain event. It is registered in **every** process — a handler is
         * discovered from the container, and a consumer group that only exists
         * in `api-core` would drop every suspension decided while an API
         * replica was restarting.
         *
         * `IdentitySupportContributor` claims six of feature map §38's support
         * panels. A module holding data the console needs and absent from a
         * composition root is a console with a silently missing panel — which
         * is why it reports `unclaimed` rather than an empty object.
         */
        TrustEnforcementListener,
        IdentitySupportContributor,

        AuthenticationService,
        EmailVerificationService,
        PasswordService,
        IdentityService,

        ...(options.processors ? PROCESSORS : []),
      ],
      exports: [
        IdentityService,
        CaptchaService,
        CONTACT_VAULT,
        EMAIL_CHALLENGE,
        CREDENTIAL_VAULT,
        ROOM_TOKENS,
        ACCOUNT_SIGNALS,
        ACCOUNT_CONTACTS,
        ACCOUNT_STANDING,
        ACCOUNT_EMAIL_PROOF,
        HOME_BRANDS,
      ],
    };
  }
}
