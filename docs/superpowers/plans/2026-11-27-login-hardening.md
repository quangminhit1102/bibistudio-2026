# Login Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce stronger passwords, mandatory password change and persistent account lockout with the approved Master Admin exception.

**Architecture:** Keep Express/MySQL and bcrypt. Add transactional security state plus single-use password-change challenges; enforce mandatory change on the server before granting admin access. React renders server state and never decides whether a lock has expired.

**Tech Stack:** Node 24, Express 5, mysql2, bcryptjs, Zod, React/TanStack, node:test, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-27-login-hardening-design.md`

## Global Constraints
- 5 consecutive incorrect passwords; ordinary users require Admin unlock.
- Master delays: 60, 300, 900, 3600 seconds; cap 3600. Attempts while locked never extend the lock.
- Password: minimum 12 code points; upper/lower/number/special, common-password and username rejection; maximum 72 UTF-8 bytes for existing bcrypt.
- All existing accounts require change; no implicit probe exemption. New valid-password accounts start compliant.
- Master self-change only; preserve other immutable-master rules.
- No production changes or deployment in this phase; preserve user changes to AGENTS.md and docs/architecture.md. No rewritten git history.
- Read docs/build-and-deploy.md and docs/architecture.md; verify source base before execution (local branch may differ from deployed/main).

## Review Focus
1. Concurrent bad passwords cannot bypass the fifth-attempt threshold (Task 2).
2. Old access/refresh tokens cannot bypass mandatory change (Task 3).
3. Nonexistent usernames must not reveal account existence via lock responses (Task 2).
4. Multi-byte passwords cannot be silently truncated by bcrypt (Task 1).
5. A passing new release must not allow rollback into older auth enforcement (Task 6).

## Task 1 — Password policy
**Files:** create `backend/src/auth/password-policy.ts`, `backend/test/password-policy.test.mjs`; modify `backend/src/accounts/routes.ts`, `backend/src/accounts/service.ts`, `backend/src/db/seed.ts`.
**Interface:** `validatePasswordPolicy(password: string, username: string): { valid: boolean; violations: string[] }`; export immutable policy version. Do not change verifyPassword semantics for legacy login.
- [ ] Write tests for length 11/12, missing classes, whitespace-only special, username case variations, common password, 72/73 UTF-8 bytes and valid Vietnamese text.
- [ ] Run backend build/test; verify new tests fail before implementation.
- [ ] Implement deterministic policy and local blocklist with documented source/license; enforce at account creation, admin password reset, seed and self-change boundary. An admin reset must flag mandatory self-change.
- [ ] Run `npm --prefix backend test`; assert policy tests pass and existing login tests remain valid. Commit only task files.

## Task 2 — Durable lockout state
**Files:** create `backend/migrations/005_login_security.sql`, `backend/src/auth/login-security.ts`, `backend/test/login-security.test.mjs`; modify `backend/src/auth/service.ts`, `backend/src/auth/routes.ts`, `backend/src/auth/cleanup.ts`, `backend/test/auth.test.mjs`, `backend/test/migrations.test.mjs`.
**Schema:** CREATE TABLE `user_login_security` (user_id PK/FK, failed_attempts, lock_level, locked_until nullable, admin_unlock_required, password_policy_version, timestamps); CREATE TABLE `password_change_challenges` (hashed token PK, user_id FK, auth_version, expires_at, consumed_at). Use current migrations' types/index conventions. No ALTER in this runner.
**Interfaces:** pure `nextLoginFailure(state, isMaster, now): LoginSecurityState`; transaction helpers read/create security state under locked user. Missing policy version defaults to 0; version 1 is compliant.
- [ ] Write MySQL tests: ordinary attempt 4 allowed/5 blocked; Master fifth failure=60s, next failures after expiry=300/900/3600/3600s; exact expiry boundary; success reset; restart persistence.
- [ ] Add concurrency tests with parallel failures/success, inactive/deleted users, nonexistent identities, and requests during lock leaving state unchanged. Existing network/identity throttles remain enabled and database-backed.
- [ ] Implement serialization with existing user-row lock. Return failures after transaction commits; revalidate password hash after locking to prevent concurrent reset races. Generic credential errors; unknown identities get equivalent bounded rate/lock behavior without unbounded permanent rows.
- [ ] Run `npm --prefix backend test`; inspect audit events contain no credentials/tokens. Commit task files.

## Task 3 — Mandatory change and self-change API
**Files:** create `backend/src/auth/password-change.ts`, `backend/test/password-change.test.mjs`; modify `backend/src/auth/{routes,service,repository,tokens}.ts`, `backend/src/authorization/middleware.ts`, `backend/src/http/contracts.ts`, `backend/test/auth-http.test.mjs`.
**Interfaces:** login response is discriminated: existing auth grant or `{ status: 'password_change_required' }` plus HttpOnly challenge cookie. `POST /api/auth/change-password` accepts `{newPassword, confirmPassword}` and only valid challenge; `GET /api/auth/password-change-status` restores challenge UI state; logout clears/revokes both kinds. For voluntary self-change accept authenticated current-password verification to issue the same challenge, including Master Admin.
- [ ] Write failing tests: existing compliant-looking hashes still require change; legacy short password can authenticate into challenge; no normal access/refresh token issued; challenge expires at 10 minutes and cannot replay.
- [ ] Test old access/refresh tokens and direct admin API calls rejected before compliance; disabled/deleted account and changed auth_version invalidate challenge; concurrent submissions only one succeeds; new password cannot equal old password.
- [ ] Implement random challenge generation/hash storage and existing origin/CSRF protection; bounded rate limiting; atomic password hash update, policy version update, session revocation, auth_version increment, challenge invalidation and audit. Return success without normal grant; require login again.
- [ ] Run `npm --prefix backend test`; assert no route grants business permissions from restricted challenge. Commit task files.

## Task 4 — Admin unlock
**Files:** modify `backend/src/accounts/{routes,service,repository}.ts`, `backend/src/authorization/registry.ts`, `backend/src/http/contracts.ts`; create `backend/test/account-unlock.test.mjs`.
**Interface:** `PATCH /api/accounts/:id/unlock`, guarded by `account.unlock`, returns refreshed account DTO; DTO adds login-lock status distinct from active. Use existing revision/concurrency pattern.
- [ ] Test 401/403, full-access Admin success, delegated permission, stale revision, protected Master rejection, inactive account remains inactive, already-unlocked idempotency.
- [ ] Implement atomic reset of failure/lock state with audit actor/target. Do not reset password or activate account. Preserve protected master restrictions elsewhere.
- [ ] Run `npm --prefix backend test`; commit task files.

## Task 5 — Vietnamese UI
**Files:** modify `src/features/admin/accounts/pages/login.tsx`, `src/features/admin/accounts/auth/{contracts,http-service}.ts`, `src/features/admin/services/context.tsx`, `src/lib/admin-http.ts`, `src/features/admin/accounts/{server-accounts,server-account-detail,account-form}.tsx`, `src/features/admin/accounts/permissions.ts`; create `src/features/admin/accounts/auth/change-password-form.tsx` and focused tests alongside existing admin tests.
**Interfaces:** client auth state includes restricted `password_change_required` without normal principal; model server lock retry time as UTC timestamp. Never put password/challenge/access token in localStorage or URL.
- [ ] Write UI tests for required-change routing, reload recovery, mismatch/validation errors, double-submit protection, lock countdown, expired lock permitting another attempt, and refresh single-flight without redirect loops.
- [ ] Implement accessible password requirement checklist, visibility toggle, inline errors; new-password autocomplete and paste/password-manager support. Existing login accepts old policy. Account table shows login lock independently of active/inactive; unlock button permission-controlled with confirmation.
- [ ] Run `npm run test:admin`; verify desktop/mobile using Playwright MCP. Capture local screenshots of login lock, mandatory-change form and Admin unlock. Do not expose passwords in screenshots. Commit task files.

## Task 6 — Release compatibility and final acceptance
**Files:** modify `scripts/auth-release.test.mjs`, `scripts/auth-rollback.test.mjs`, `scripts/auth-ui-check.mjs`, `backend/test/release-acceptance.test.mjs`, `ops/database-metadata.cjs`, `ops/database-lifecycle.cjs`, `backend/src/db/{release-probe,probe-identity}.ts`, `docs/build-and-deploy.md`; add a local acceptance report under `docs/superpowers/`.
- [ ] Test v4→v5 migration on disposable MySQL, checksum preservation, repeated migration, backup/restore to verifier and clean rejection of dirty schema. No destructive production migration.
- [ ] Add release tests rejecting old-code rollback that ignores enforcement. Keep current fail-closed schema bounds; do not simply widen compatibleMax. Document that production needs a security-compatible rollback release tested before activation.
- [ ] Test probe identity is also subject to password-change requirement. Design and test local credential rotation plus matching probe secret update; do not silently exempt probe or overwrite hosting secrets. Record production credential preparation as a deployment gate requiring a concrete operator procedure.
- [ ] Run `npm --prefix backend test`, `npm run test:admin`, `node --test scripts/auth-release.test.mjs scripts/auth-rollback.test.mjs`, `npm run check`, `npm run build` on Node 24. Tests requiring MySQL must run against disposable DB, not be silently skipped.
- [ ] Start FE/BE with `npm run dev`; verify actual HTTP/database behavior and UI: ordinary five-failure lock, Admin unlock, all Master delay boundaries via test clock in test-only environment, forced change, old-session rejection, successful relogin and unaffected visitor access/RBAC.
- [ ] Record commands/results/screenshots, remaining deployment gates, file list and rollback limitations. Commit scoped changes; no production dispatch. Stop for local user review.

## Self-review
Approved behavior maps to Tasks 1–5; operational acceptance maps to Task 6. Restricted challenge never becomes a principal. Master exception uses is_master. Migration is additive and uses CREATE TABLE as required by the runner. Probe preparation and secure rollback are explicit production blockers, not claims of compatibility. Implementation must verify the latest main base before allocating migration number 005.
