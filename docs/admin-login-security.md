# Admin login security

## Self-service rollout plan · identity schema 6

1. Migrate an isolated copy using the immutable migrations through 006_authenticator.sql. Verify readiness and an independent restore of the database and private assets. Only encrypted records are stored in user_authenticators.
2. Provision AUTH_MFA_ENCRYPTION_KEY once per environment in backend private configuration. Generate 32 random bytes encoded as 64 lowercase hex characters. Use the same value on every worker. Keep it separate from JWT signing, deployment artifacts, browser configuration and DB backups. Preserve a separately protected recovery copy. Local setup generates its own key. Missing configuration disables new setups. An unreadable record or simultaneous operator and database enrollment blocks authentication.
3. Exercise profile activation, login, refresh, replay rejection, recovery, lost-device removal and legacy accounts on staging. Validate recovery with a second operator before changing policy. Keep AUTH_REQUIRE_PRIVILEGED_MFA false until enrollment and recovery have been verified for every privileged account.
4. For release, stage a tested schema-6 recovery build first. The schema-5 application ignores stored factors and must never be used as a rollback target after migration. The current receiver will reject direct migration from 5 without a compatible target. Do not bypass that check. Plan a maintenance window and verified restore before first activation. Never restore old factor records in isolation, as this could revive consumed recovery codes.
5. After activation, verify readiness, account status and synthetic login in isolation. Preserve the key during restores. Do not replace the key directly to rotate it. A controlled re-encryption of all stored records and coordinated worker cutover are required.

### Hồ sơ → Xác thực hai bước

Authenticate with the current password to begin. Scan the locally rendered QR or enter the key manually on the same phone. Save the eight recovery codes in a password manager. Submit a fresh six-digit OTP within ten minutes. Only this last operation activates the factor. A stateless encrypted setup ticket is bound to the user, session, auth version and expiry. Leaving the screen discards the browser copy. The ticket remains valid until expiry or revocation. Keep response and request bodies out of logs and recordings.

GET /api/auth/mfa returns status only. POST /api/auth/mfa accepts start, confirm and disable actions with browser-origin and bearer checks. The server limits changes per account. AES-256-GCM protects the seed and recovery code digests with account-bound authenticated data. Login accepts a formatted single-use recovery code in the existing otp field. Logging in with a recovery code keeps MFA active. When the device is lost, use a separate unused code and your password to disable the old factor, then enroll the replacement. With no second code or a mandatory policy, contact a verified recovery operator. Enabling or disabling invalidates all sessions. Wait for the next OTP before signing back in.

## Behavior

- An operator can still enroll a user by immutable UUID. A configured account always requires password and Authenticator. A password by itself grants neither a session nor a password-change challenge for these accounts.
- MFA uses six digits, SHA-1, 30-second steps and a one-step clock tolerance. The login form prompts only after password validation. The second request resubmits credentials over HTTPS. Keep request-body logging off. Operator-managed accounts have no self-service recovery codes. There is no remembered device or email fallback. TOTP can be phished.
- Master users, full-access roles and roles with account or role management permissions other than view are privileged. With enforcement enabled they cannot log in without enrollment. New privileged and enrolled sessions expire after 30 minutes of inactivity or eight hours in total. Ordinary unenrolled accounts retain seven days idle and thirty days absolute. Access JWTs still expire after 15 minutes.
- The fifth consecutive invalid password or invalid/reused OTP triggers a one-minute delay. Subsequent failures after expiry trigger five, fifteen and then sixty minutes. A successful complete login resets the counter. Existing explicit locks still require the administrative unlock flow.
- The existing InnoDB rate_limit_counters table holds opaque HMAC keys for single-use OTPs (90 seconds) and MFA evidence bound to the session ID or password challenge hash through expiry. Every worker must use the same database, JWT key, MFA settings and synchronized clock. Normal expired-row cleanup is safe. Clearing live rows loses replay protection and terminates MFA sessions. Do not truncate this table. Audit actions include auth.mfa_success, auth.mfa_failure and auth.mfa_enrollment_required. No codes or seeds are logged.

## Legacy operator rollout

1. Back up private configuration securely. Inventory privileged UUIDs, including delegated roles and any automated accounts. Verify an independent recovery operator and access to the secret manager. Start on an isolated staging installation with synthetic accounts.
2. Generate 20 random bytes per account with a secure generator and encode as 32 uppercase Base32 characters without padding. Provision each authenticator through an independently authenticated channel. Put only the mapping in the backend secret environment as AUTH_TOTP_SEEDS in the format `<lowercase-uuid>:<base32>,<lowercase-uuid>:<base32>`. Omit the variable for no enrollments. Empty entries, shared keys, duplicate UUIDs and malformed values prevent startup. Never use a frontend variable or include this mapping in Git, builds, logs or support tickets.
3. Keep AUTH_REQUIRE_PRIVILEGED_MFA unset or false during enrollment. Update all workers together, draining old workers. Verify every intended user needs an OTP and has a working device. Test replay rejection, refresh, logout and forced password changes. Check the UUID mapping carefully. A syntactically valid UUID may be absent from the database.
4. Set AUTH_REQUIRE_PRIVILEGED_MFA=true only after coverage and recovery are verified. A missing privileged seed now blocks access, including refresh. Check audit events and lockouts. Monitor time synchronization and expired-counter cleanup.

## Recovery and rollback

For a lost device, verify identity independently, revoke affected sessions, invalidate pending password changes and replace the seed with a fresh one across all workers. Never restore a retired seed. Changing the key invalidates old MFA evidence. Removing a mapping can disable MFA for an account, so do not remove it as a recovery shortcut. Drain old workers during rotation.

An older application ignores MFA settings. Treat rollback as a security downgrade. Restrict admin access first, revoke sessions and pending challenges, restore a compatible application and private configuration under operator control, then verify authentication before reopening access. No database downgrade is required.

## Two-stage ERP9 upgrade

The temporary recovery build ships 001–005 as migrations and 006 as a read-only proof. It verifies the exact history and table state on login, rejects dirty history, preserves legacy factors, and disables setup changes. It never applies identity DDL. Stage it on a clean v5 database without the new key. Verify health, login and the paired backup before promotion. Keep its release ID for rollback.

The second build must ship all six migrations and no bridge proof. During maintenance apply 006 with the ordinary receiver and verify readiness. Provision the same protected encryption key on all workers before allowing enrollment. For rollback after migration keep the key and schema 6, and select only the verified recovery build. Never select the original v5 app after migration.
