# Admin login security

This change is reconstructed from the handover against a31f4c2. It introduces no schema migration. The original unpublished patch was unavailable.

## Behavior

- The operator enrolls each user by immutable UUID. A configured account always requires password and Authenticator. A password by itself grants neither a session nor a password-change challenge for these accounts.
- MFA uses six digits, SHA-1, 30-second steps and a one-step clock tolerance. The login form prompts only after password validation. The second request resubmits credentials over HTTPS. Keep request-body logging off. There is no remembered device, recovery code, email fallback or self-enrollment. TOTP can be phished.
- Master users, full-access roles and roles with account or role management permissions other than view are privileged. With enforcement enabled they cannot log in without enrollment. New privileged and enrolled sessions expire after 30 minutes of inactivity or eight hours in total. Ordinary unenrolled accounts retain seven days idle and thirty days absolute. Access JWTs still expire after 15 minutes.
- The fifth consecutive invalid password or invalid/reused OTP triggers a one-minute delay. Subsequent failures after expiry trigger five, fifteen and then sixty minutes. A successful complete login resets the counter. Existing explicit locks still require the administrative unlock flow.
- The existing InnoDB rate_limit_counters table holds opaque HMAC keys for single-use OTPs (90 seconds) and MFA evidence bound to the session ID or password challenge hash through expiry. Every worker must use the same database, JWT key, MFA settings and synchronized clock. Normal expired-row cleanup is safe. Clearing live rows loses replay protection and terminates MFA sessions. Do not truncate this table. Audit actions include auth.mfa_success, auth.mfa_failure and auth.mfa_enrollment_required. No codes or seeds are logged.

## Operator rollout

1. Back up private configuration securely. Inventory privileged UUIDs, including delegated roles and any automated accounts. Verify an independent recovery operator and access to the secret manager. Start on an isolated staging installation with synthetic accounts.
2. Generate 20 random bytes per account with a secure generator and encode as 32 uppercase Base32 characters without padding. Provision each authenticator through an independently authenticated channel. Put only the mapping in the backend secret environment as AUTH_TOTP_SEEDS in the format `<lowercase-uuid>:<base32>,<lowercase-uuid>:<base32>`. Omit the variable for no enrollments. Empty entries, shared keys, duplicate UUIDs and malformed values prevent startup. Never use a frontend variable or include this mapping in Git, builds, logs or support tickets.
3. Keep AUTH_REQUIRE_PRIVILEGED_MFA unset or false during enrollment. Update all workers together, draining old workers. Verify every intended user needs an OTP and has a working device. Test replay rejection, refresh, logout and forced password changes. Check the UUID mapping carefully. A syntactically valid UUID may be absent from the database.
4. Set AUTH_REQUIRE_PRIVILEGED_MFA=true only after coverage and recovery are verified. A missing privileged seed now blocks access, including refresh. Check audit events and lockouts. Monitor time synchronization and expired-counter cleanup.

## Recovery and rollback

For a lost device, verify identity independently, revoke affected sessions, invalidate pending password changes and replace the seed with a fresh one across all workers. Never restore a retired seed. Changing the key invalidates old MFA evidence. Removing a mapping can disable MFA for an account, so do not remove it as a recovery shortcut. Drain old workers during rotation.

An older application ignores MFA settings. Treat rollback as a security downgrade. Restrict admin access first, revoke sessions and pending challenges, restore a compatible application and private configuration under operator control, then verify authentication before reopening access. No database downgrade is required.
