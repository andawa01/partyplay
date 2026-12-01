# PartyPlay — Backend remediation plan

**Basis:** read-only backend audit, 29 November 2026.
**Scope:** the Express/TypeScript API in `server/`, its Prisma schema and migrations, CI and deployment docs.
**Purpose:** turn the audit findings into an ordered, testable work plan. This document does not change runtime behaviour.

Status key: **READY** · **BLOCKED** (needs a decision) · **DEFERRED**

---

## 0. The short version

Do not start with M-Pesa. Start with the security envelope, because every admin and
customer record is currently reachable from a session cookie that has no CSRF token, no
account lockout and no forced revocation on password change.

**Minimum safe release, in order:**

1. CSRF protection on every mutating cookie route.
2. Per-account login lockout + auth event logging.
3. `sessionVersion` bump on password change; remove default admin credentials from seed
   and env templates.
4. Admin route throttling + security headers.
5. Decide what “M-Pesa simulated” means; then build the Daraja-shaped simulation.
6. Idempotency keys on booking creation and payment recording.
7. Payment mutation audit trail.

Everything else can follow. Items 1–4 are days, not weeks, and they remove the findings
most likely to cost money or expose customer data. Items 5–6 are the next money-critical
block.

---

## 1. Decisions needed before work starts

These are the only true blockers. Everything else can be sequenced without an answer.

**Resolved:** all six decisions use the defaults below — D1 Daraja-shaped simulation,
D2 double-submit CSRF, D3 guest capability, D4 7-year financial / 18-month request
retention, D5 block with a captured guest count, D6 no API versioning for the MVP.

| ID | Decision | Default if you do not decide | Why it matters |
|---|---|---|---|
| D1 | Is the M-Pesa simulation in scope, or is the real Daraja integration next? | Build a Daraja-shaped **simulation** first, with a clean swap point. | The audit found no simulation at all. The plan below assumes a simulation is built. |
| D2 | CSRF: full double-submit token, or strict `Origin`/`Referer` check + `SameSite=Lax`? | Double-submit token, because it is testable and matches the stated requirement. | Changes middleware, login response and client work. |
| D3 | Do customers get accounts, or stay guest-capability based? | Guest capability: booking code + phone/email confirmation. | Determines the cancel/reschedule design. |
| D4 | Retention period for bookings, payments and customer contact data? | 7 years for payment/tax records; anonymise expired/cancelled requests after 18 months. | Determines the purge job and privacy posture. |
| D5 | Should package guest limits block booking, or warn? | Block, with a captured guest count. | `Package.minQuantity`/`maxQuantity` are currently dead fields. |
| D6 | Is `/api/v1` required by a client contract? | No versioning for MVP; document the decision. | Adding it later is a breaking change for callers. |

---

## 2. Phase 1 — Security envelope (start here)

**Status:** DONE — merged in PR #45.
**Goal:** make the current admin surface safe to expose before adding features.

### P1-01 — CSRF protection on mutating routes

- **Status:** DONE · **Effort:** M · **Depends on:** D2
- **Files:** new `server/src/middleware/csrf.ts`; `server/src/app.ts`; `server/src/controllers/auth.ts`; client request layer.
- **Work:**
  - Issue a per-session CSRF token on login; return it in a readable cookie or response body.
  - Validate token on every `POST`/`PUT`/`PATCH`/`DELETE` under `/api/admin` and `/api/auth` except login itself (and the M-Pesa callback, which uses its own signature check).
  - Keep `SameSite=Lax` as defence in depth.
  - Apply validation centrally, not route-by-route, so a future route cannot forget it.
- **Acceptance:**
  - A mutating request without a valid token gets `403 CSRF_INVALID`.
  - A request with a mismatched token gets `403`.
  - Login issues a fresh token; reset/logout invalidates it.
  - The existing happy-path HTTP suite still passes with the token added.
- **Tests:** new cases in `server/src/app.test.ts` for missing, stale and valid tokens; one case proving GET is unaffected.

### P1-02 — Per-account login lockout

- **Status:** DONE · **Effort:** M · **Depends on:** none
- **Files:** `server/prisma/schema.prisma`; new migration; `server/src/services/auth.ts`; `server/src/controllers/auth.ts`.
- **Work:**
  - Add `failedLoginAttempts`, `lastFailedLoginAt`, `lockedUntil` to `Admin`.
  - Count failures per account; lock for a configurable window after N failures.
  - Reset the counters on a successful login.
  - Keep the existing IP limiter; the two controls solve different attacks.
  - Unknown emails must behave identically to a locked account from the caller’s point of view.
- **Acceptance:**
  - Five failures within 15 minutes lock the account for 15 minutes.
  - A locked account cannot log in even with the correct password until the window passes.
  - A correct login after the window clears the counter.
  - Timing/response does not reveal whether the email exists.
- **Tests:** unit tests for the counter state machine; HTTP cases for lock, unlock and unknown-email symmetry.

### P1-03 — Session revocation and credential hygiene

- **Status:** DONE · **Effort:** S–M · **Depends on:** none
- **Files:** `server/src/services/auth.ts`; `server/src/controllers/auth.ts`; `server/src/seed.ts`; `server/.env.example`; `.env.production.example`; `server/src/scripts/create-admin.ts`.
- **Work:**
  - Bump `Admin.sessionVersion` in `changePassword`, not only in `resetPassword`.
  - Decide on server-side logout: either a session table (`jti`, `adminId`, `expiresAt`, `revokedAt`) or accept short-lived tokens and document the limitation.
  - Remove the hardcoded seed password; require `ADMIN_PASSWORD` or generate one and print it once.
  - Remove `ChangeMe-2024` from both env examples; keep only a placeholder with instructions.
- **Acceptance:**
  - Changing a password invalidates every other session immediately.
  - No committed default password can create a working owner account.
  - Logout invalidates the current session server-side if the session table path is chosen.
- **Tests:** password-change-then-old-cookie-gets-401; seed refuses to run without a strong password.

### P1-04 — Admin throttling and security headers

- **Status:** DONE · **Effort:** S · **Depends on:** none
- **Files:** `server/src/routes/admin.ts`; `server/src/app.ts`; `Caddyfile`; optionally `server/package.json` (Helmet).
- **Work:**
  - Add a general admin rate limit (for example 300 requests per 15 minutes per IP/session) on top of route-specific limits.
  - Add security headers: HSTS, `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors`, `Referrer-Policy`, and a conservative CSP.
  - Prefer doing this at Caddy for the static app and at Express for API responses, so the headers are not dependent on one layer.
- **Acceptance:**
  - A stolen session cannot hammer admin endpoints at unlimited speed.
  - `curl -I` shows the expected headers on both the app and API responses.
- **Tests:** one throttling case; header assertions in the HTTP suite.

### P1-05 — Auth event audit

- **Status:** DONE · **Effort:** M · **Depends on:** P1-02
- **Files:** `server/prisma/schema.prisma`; new migration; new `server/src/services/audit.ts`; `server/src/services/auth.ts`.
- **Work:**
  - Add a generic `AuditLog` model: actor id, action, entity type/id, IP, user agent, metadata JSON, created timestamp.
  - Record login success, login failure, lockout, logout, password change and password reset.
  - Keep it append-only from the application’s perspective.
- **Acceptance:**
  - Every auth event above produces one row with the actor (or attempted email) and timestamp.
  - No password or token value is stored in metadata.
- **Tests:** unit test the writer; HTTP cases assert rows for success and failure.

### P1-06 — Phone normalisation

- **Status:** DONE · **Effort:** S · **Depends on:** none
- **Files:** `server/src/schemas/common.ts`; `server/src/services/bookings.ts`; migrations if stored format changes.
- **Work:**
  - Accept `07XXXXXXXX`, `01XXXXXXXX`, `+2547XXXXXXXX`, `2547XXXXXXXX` and normalise to one stored format.
  - Keep the stored format explicit (recommend E.164 `+2547XXXXXXXX`).
  - Backfill existing customer phones before enforcing a new format.
- **Acceptance:**
  - All four input forms resolve to the same customer and the same M-Pesa MSISDN.
  - Invalid lengths/prefixes are rejected with a clear 400.
- **Tests:** table-driven unit tests for every accepted and rejected form; one booking-creation case proving two formats merge to one customer.

**Phase 1 exit criteria:** all of P1-01 through P1-06 merged; `npm run lint`, `npm run typecheck`, `npm test --workspace server` pass in CI; no default credentials in the repo.

---

## 3. Phase 2 — Money and M-Pesa

**Status:** DONE — Daraja-shaped simulation and payment audit shipped; real Daraja credentials remain a deployment task.
**Goal:** make the payment record honest and make the simulated callback survivable when
swapped for Daraja.

### P2-01 — Payment schema for a real provider

- **Status:** DONE · **Effort:** M · **Depends on:** D1
- **Files:** `server/prisma/schema.prisma`; new migration; `server/src/services/payments.ts`; `server/src/schemas/payments.ts`.
- **Work:**
  - Add `payerPhone`, `checkoutRequestId`, `merchantRequestId`, `resultCode`, `resultDesc`, `mpesaReceiptNumber`, `rawCallback` (JSON) and timestamps to `Payment`, or a child `PaymentAttempt` table.
  - Make the provider transaction identifier unique.
  - Keep the existing manual payment path working.
- **Acceptance:**
  - A callback can be stored without losing any Daraja field.
  - The same `mpesaReceiptNumber` or `checkoutRequestId` cannot create two payments.
- **Tests:** migration applies from empty; duplicate insert is rejected.

### P2-02 — Daraja-shaped simulation

- **Status:** DONE · **Effort:** L · **Depends on:** P2-01
- **Files:** new `server/src/services/mpesa.ts`; new `server/src/controllers/mpesa.ts`; routes; `server/src/app.ts`; env example.
- **Work:**
  - `POST /api/admin/bookings/:id/payments/mpesa/stkpush` (admin scoped): validates phone/amount, creates a PENDING payment and returns a Daraja-shaped response with `CheckoutRequestID`.
  - `POST /api/payments/mpesa/callback`: accepts the real callback envelope (`Body.stkCallback` with `CheckoutRequestID`, `ResultCode`, `ResultDesc`, `CallbackMetadata.Item` entries for `MpesaReceiptNumber`, `Amount`, `PhoneNumber`).
  - The simulation writes exactly that shape internally, not a simplified custom object.
  - Callback handling updates the payment to PAID/FAILED and recomputes `Booking.paidAmount` inside one transaction.
  - Guard the simulate endpoint so it cannot run in production by accident; the callback endpoint uses a shared-secret or signature check.
- **Acceptance:**
  - Posting a real Daraja sample payload marks the booking paid.
  - Posting the same callback twice changes nothing the second time.
  - A failed `ResultCode` marks the payment FAILED without touching the booking total.
  - Swapping the simulation for Daraja changes the transport/provider module only, not booking or payment logic.
- **Tests:** fixture-based callback tests for success, failure, duplicate and malformed payload; one test that the booking’s derived payment status changes correctly.

### P2-03 — Idempotency keys

- **Status:** DONE · **Effort:** M · **Depends on:** none
- **Files:** new `IdempotencyKey` model + migration; new middleware/service; `server/src/routes/bookings.ts`; payment create route.
- **Work:**
  - Accept `Idempotency-Key` on booking creation and payment creation.
  - Store key, actor/capability, request hash, response status/body, created/expires timestamps.
  - Unique constraint on `(key, scope)`.
  - Replay returns the original response; a different body with the same key returns `409`.
- **Acceptance:**
  - Double-click on booking creation returns one booking, not two.
  - Double-submit of a payment returns one payment row.
  - A retry after a network failure returns the original result.
- **Tests:** concurrent duplicate requests; replay with a changed body; expired key behaves as a new request.

### P2-04 — Payment mutation audit

- **Status:** DONE · **Effort:** S · **Depends on:** P1-05
- **Files:** `server/src/services/payments.ts`; `server/src/services/audit.ts`.
- **Work:**
  - Record actor, action, before/after for payment create, update and delete.
  - Do not log full card/bank details; this is M-Pesa/cash, so amounts and refs are enough.
- **Acceptance:**
  - Deleting a payment leaves an audit row that survives the deletion.
  - Editing status or reference records both values.

### P2-05 — Refund actor and reason completeness

- **Status:** DONE · **Effort:** S
- **Files:** `server/src/services/payments.ts`; schema if a `reasonCode` is wanted.
- **Work:** verify every refund path records `refundedById`, `reason`, `reference` and timestamp; add an audit row as well as the immutable refund row.
- **Acceptance:** refund history can answer who, when, why and how much without joining optional relations.

**Phase 2 exit criteria:** the M-Pesa simulation can be driven end-to-end with Daraja-shaped JSON; duplicate callbacks are harmless; double-submits create one booking/payment; every payment mutation has an actor.

---

## 4. Phase 3 — Booking rules

**Status:** DONE — merged in PR #48.
**Goal:** close the gaps between what the business promises and what the server allows.

### P3-01 — Lead time

- **Status:** DONE · **Effort:** S · **Depends on:** none
- **Files:** `server/src/services/bookings.ts`; `server/prisma/schema.prisma` (`SiteSetting`); admin settings schema/controller; admin Settings page (booking rules form).
- **Work:** add `minNoticeHours` (and optionally `sameDayCutoffHour`) to settings; enforce in `parseBookingRange` and in the public availability response.
- **Acceptance:** a booking inside the cutoff gets a clear 400; the settings value is editable by managers; tests use a fixed clock.

### P3-02 — Business-closed days

- **Status:** DONE · **Effort:** M
- **Files:** new `BusinessClosure` model + migration; availability service; booking creation; admin routes; admin catalogue Closed days tab.
- **Work:** model whole-day or date-range closures (holidays, staff rest days). Block creation and confirmation on those dates; surface them in the calendar.
- **Acceptance:** a closed day cannot be booked even if equipment is free; reopening a day restores availability without data repair.

### P3-03 — Customer cancellation and reschedule

- **Status:** DONE (D3 default: guest capability) · **Effort:** L
- **Files:** `server/src/routes/bookings.ts`; `server/src/services/bookings.ts`; booking schema; client status page and guest actions panel.
- **Work:** guest-capability flow (code + phone/email confirmation) or customer accounts. Enforce cutoff, max reschedules and allowed transitions; record the actor and reason.
- **Acceptance:** booked→cancelled works once and only before the cutoff; cancelled→paid is impossible; every reschedule is capped and audited.

### P3-04 — Package guest limits

- **Status:** DONE (D5 default: block, with guest count) · **Effort:** M
- **Files:** `server/src/schemas/bookings.ts`; `server/src/services/bookings.ts`; pricing; booking form.
- **Work:** capture `guestCount`; enforce package min/max; decide whether price changes with guests. If not, at least reject unsuitable packages.
- **Acceptance:** a package below its minimum or above its maximum cannot be booked; the error names the allowed range.

### P3-05 — Discount engine and redemption tracking

- **Status:** DONE · **Effort:** L
- **Files:** new `OfferRedemption` model + migration; `server/src/services/discounts.ts`; booking creation and quote; offers service; booking form and offers panel.
- **Work:** resolve a promo code server-side, validate active window/target, enforce per-code and per-customer caps, store the redemption in the booking transaction, and expose usage counts to admins.
- **Acceptance:** a code applies once per customer; the cap is enforced under concurrency; an expired or inapplicable code is rejected; the booking stores the discount and the redemption points at it.

### P3-06 — Double-booking hardening

- **Status:** DONE · **Effort:** M
- **Files:** `server/src/services/bookings.ts`; mixed-set concurrency test in `server/src/app.test.ts`.
- **Work:** either add a per-equipment advisory lock (one lock per equipment id, acquired in sorted order) or a PostgreSQL exclusion constraint on equipment/date ranges. Keep the current retry loop.
- **Acceptance:** concurrent requests with overlapping-but-different equipment sets cannot oversell; the existing last-unit test still passes; add a mixed-set concurrency test.

---

## 5. Phase 4 — Platform and documentation

**Status:** DONE — all items implemented on `fix/phase4-platform` in commit `d27690e`;
pending merge.

### P4-01 — Pagination on remaining lists
**Status:** DONE · **Effort:** S. Offers, packages, categories, transport providers and payment lists accept `page/pageSize` and return `{ data, meta }` with `total`, `page`, `pageSize` and `totalPages`. The admin catalogue lists have Previous/Next controls.

### P4-02 — API versioning decision
**Status:** DONE (D6: no versioning for the MVP) · **Effort:** S. Unversioned `/api` is the documented contract in the root README; there is no `/api/v1` alias, and adding versioning later is recorded as a breaking-change exercise.

### P4-03 — README, OpenAPI, LICENSE
**Status:** DONE · **Effort:** M. Root `README.md` covers setup, environment, scripts, architecture and auth flow. `docs/openapi.yaml` is a hand-written OpenAPI 3 contract covering the public API and every current admin route (76 operations, checked against `server/src/routes`). The project is MIT licensed in `LICENSE`; confirm the license choice before release.

### P4-04 — Retention and purge
**Status:** DONE (D4: 7 years financial, 18 months requests) · **Effort:** M. `server/src/jobs/retention.ts` anonymises stale requests, deletes expired idempotency keys and expires audit logs after 7 years, with a `--dry-run` mode. The policy, schedule and backup implications are in `docs/retention.md`; the production compose stack runs it as the `retention` service.

### P4-05 — Error and success envelope consistency
**Status:** DONE · **Effort:** S–M. Success is `{ data, meta? }`; lists now carry pagination meta. The error envelope is unchanged. The README documents the operational exceptions (health probe, CSV export, M-Pesa callback, `204`).

### P4-06 — Catalogue/settings audit
**Status:** DONE · **Effort:** S · **Depends on:** P1-05. Equipment, package, offer, blackout and settings changes record the actor and before/after snapshots.

---

## 6. Suggested sequence

| Slot | Work | Why here |
|---|---|---|
| Week 1 | P1-01, P1-03, P1-04 | Closes the broadest exposure with the least design churn. |
| Week 1–2 | P1-02, P1-05 | Lockout needs the audit writer; do them together. |
| Week 2 | P1-06 | Cheap, and required before any M-Pesa phone handling. |
| Week 2–3 | P2-01, P2-02 | Settle the M-Pesa truth and build the swap-ready simulation. |
| Week 3 | P2-03, P2-04, P2-05 | Idempotency and money audit before real traffic. |
| Week 4 | P3-01, P3-02, P3-06 | Booking safety at the server boundary. |
| Week 5 | P3-03, P3-04, P3-05 | Customer-facing rules and discounts. |
| Week 6 | P4-01 through P4-06 | Platform polish and documentation. |

Do not compress this into “M-Pesa first”. The payment simulation is worthless if the admin
session that triggers it can be CSRF’d or brute-forced.

---

## 7. Verification per phase

Every phase must leave these green in CI:

```bash
npm run lint
npm run format:check
npm run typecheck
npm test --workspace server
```

Plus phase-specific evidence:

| Phase | Extra evidence |
|---|---|
| 1 | HTTP tests for CSRF, lockout, password-change revocation; header assertions; no default credentials in a fresh clone. |
| 2 | A real Daraja sample callback fixture succeeds; duplicate callback is a no-op; double-submit produces one row; audit rows exist for every payment mutation. |
| 3 | Fixed-clock lead-time tests; closed-day rejection; cancellation/reschedule transition tests; concurrent mixed-set booking test; discount cap concurrency test. |
| 4 | Pagination contract tests on the remaining lists; Redocly lint passes for `docs/openapi.yaml`; retention dry-run report. CI's empty-database migration job covers schema drift. |

---

## 8. Out of scope for this plan

- Real Daraja credentials and production provider onboarding.
- WhatsApp/SMS notifications.
- Multi-tenant or multi-location support.
- A full CRM/customer merge tool.
- Payment-provider automated refunds.
- Staging environment and external monitoring (track separately; they are operational, not code fixes).

---

## 9. What to do first, concretely

If work starts tomorrow, the first branch should contain only:

1. CSRF middleware and its tests.
2. `sessionVersion` bump on password change.
3. Removal of the seed/env default password.
4. Security headers and an admin-wide rate limit.

That is a small, reviewable change set that removes the worst findings without touching
booking or payment logic. The second branch should contain login lockout + auth audit.
The M-Pesa simulation starts only after D1 is answered and P2-01’s schema is agreed.
