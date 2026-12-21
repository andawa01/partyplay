# Backend gaps — what is not covered yet

**Prepared:** 15 November 2026
**Updated:** 30 November 2026 — reconciled against the Phase 1–4 remediation
**Scope:** backend and deployment through Phase 4 (`fix/phase4-platform`)
**Purpose:** a plain list of what the backend does *not* do yet, so the owner can decide
what is worth paying for next. Nothing here is a bug report against finished work — it is
the boundary of the current build. Fixed gaps are struck through and keep their original
row so the history stays readable.

Read the **risk** column as "what goes wrong in real use if this stays missing", not as
implementation difficulty. **Effort** is a rough size: S ≈ hours, M ≈ a day or two,
L ≈ a week or more.

---

## 1. What already works

For context, the backend today covers:

- Catalogue: categories, equipment, packages, offers, inventory levels, site settings.
- Availability: per-equipment and per-package checks, plus a monthly calendar.
- Booking requests: guest submission with live server-side pricing, stock holds,
  hold expiry, lookup by reference.
- Admin operations: approve, reject, cancel, complete, transport charge, payment
  records, partial/full refunds, booking date/item edits with audit history, dashboard
  summary.
- Admin auth: owner, admin and staff accounts, HttpOnly session cookie, CSRF
  double-submit tokens, per-account lockout, session revocation on password change,
  role-scoped routes, owner-managed team accounts, security headers and admin throttling.
- Audit: append-only auth, payment and catalogue/settings history with actor and
  before/after snapshots.
- Payments: manual records, partial/full refunds, idempotency keys for booking/payment
  creation, Daraja-shaped M-Pesa STK simulation and callback handling.
- Booking rules: lead time, business closures, guest limits, promo-code discounts with
  redemption caps, guest cancellation/reschedule and mixed-set advisory locking.
- Notifications: request acknowledgement, confirmation, rejection, cancellation and
  expiry emails to the customer, plus a new-request alert to the business address.
- Reports: revenue and refunds by month, bookings by status, per-equipment utilisation,
  and bookings/payments CSV exports for the accountant.
- Platform: pagination on the growing lists, documented retention/anonymisation job,
  committed HTTP smoke tests and an idempotent seed.

Everything below is what sits outside that boundary.

---

## 2. Operations and deployment — first package now covered

The O1 operations package adds a production Dockerfile, a Caddy-served client, a compose
stack with migrations, a scheduled sweeper, the retention job and a nightly `pg_dump`,
plus graceful shutdown and structured request logs. See `docs/operations.md` for the
runbook and `docs/retention.md` for the data policy.

These remain:

| Gap | Why it matters | Risk | Effort |
|---|---|---|---|
| No staging environment | Every future change is tested against the same database the owner uses. | Medium | M |
| No external monitoring | Request logs exist, but there is no error tracker or uptime alert if the process dies or a payment write fails. | **High** | M |
| Backups are on-host only | A nightly dump protects against bad writes, but the `pgbackups` volume is on the same host as Postgres. A host loss loses both. | **High** | S |

**Done in O1:** deploy definition, graceful shutdown, scheduled sweeper, nightly backup,
basic request logging, migration/restore runbook, and a restore into a disposable
database. That turns the working codebase into a working single-host service.

---

## 3. Money handling

Payments are recorded correctly, refunds are now first-class rows, and new payments cannot
exceed the balance. The remaining money gaps are about documents, audit history and
reconciliation.

| Gap | Why it matters | Risk | Effort |
|---|---|---|---|
| ~~No refund workflow~~ | **Done in F12:** partial and full refunds are recorded against a paid payment, reduce `paidAmount`, update the dashboard and are visible in the admin payment history. | — | — |
| ~~No overpayment rule~~ | **Done in F12:** a new payment may not exceed the outstanding balance; the pending-to-paid transition rechecks it. Returned money is a refund, not an implicit credit. | — | — |
| No emailed or customer-facing invoice | An admin can print a payment receipt or save it as PDF, but there is no emailed invoice, bulk statement or customer-facing payment document. | Medium | M |
| ~~Payments have no edit history~~ | **Done in P2-04:** payment create, update and delete record the actor plus before/after values in `AuditLog`; the audit row survives deletion. | — | — |
| ~~Offers are display-only~~ | **Done in P3-05:** promo codes are resolved server-side, capped per code and per customer, and stored as an `OfferRedemption` in the booking transaction. | — | — |
| No-code offers auto-apply server-side | `resolveAutomaticOffer()` auto-applies the best eligible no-code offer at booking time with cap and per-customer redemption checks. If caps are exhausted, the booking falls back to the undiscounted price. Promo codes (`offerCode`) retain full validation. | High | M |
| No daily takings / reconciliation report | The dashboard shows a month total; there is no per-day cash-up or method breakdown (cash vs M-Pesa) for closing the day. | Medium | S |

---

## 4. Booking lifecycle

The admin can change status, transport charge, rental dates and requested lines while the
booking is pending or confirmed. Customer identity and fulfilment details stay immutable.

| Gap | Why it matters | Risk | Effort |
|---|---|---|---|
| ~~No booking edit~~ | **Done in F13:** dates, equipment and package quantities can be edited on pending or confirmed bookings, with a fresh stock check, repricing and a previous/new snapshot in the edit history. | — | — |
| ~~No customer self-service cancellation~~ | **Done in P3-03:** a guest proves ownership with the booking code plus phone/email, can cancel before the cutoff and reschedule once; every change is audited. | — | — |
| ~~No guest-count enforcement~~ | **Done in P3-04:** bookings with a package require `guestCount`, and the package's min/max range is enforced with a clear allowed-range error. Standalone equipment has no guest limit. | — | — |
| ~~No blackout / maintenance dates~~ | **Done in F11:** an equipment item can be blocked for an inclusive date range without hiding it; availability, new requests and confirmations all respect the blackout. | — | — |
| No delivery scheduling or capacity | Transport is a manual charge per booking. Nothing warns that two deliveries are promised for the same hour, or that the same driver is double-booked. | Medium | L |
| No booking code rotation / customer identity | The reference code is the only credential. Anyone who learns a code sees the customer's name, phone and addresses (throttled, but not authenticated). Acceptable for an MVP; worth revisiting if codes are shared widely. | Low | M |

---

## 5. Notifications and integrations (deliberately deferred)

These were agreed out of scope for the MVP; they are listed so the owner can price them
in later without re-discovering them.

| Gap | Consequence today | Effort |
|---|---|---|
| ~~No booking emails~~ | **Done in F15:** the customer is emailed when a request arrives and when it is confirmed, rejected, cancelled or expires; the business address gets a new-request alert. Customers without an email still need a phone call. | — |
| No WhatsApp / SMS | Same events as the email notifications, but on the channel most customers actually use. Email or a manual call is the fallback. | M |
| No live M-Pesa / Daraja integration | A Daraja-shaped simulation records STK attempts and callbacks, including duplicate and failed callbacks; production still needs Safaricom credentials and a public callback URL. | L |
| No automated refunds | Tied to the refund workflow above. | M |
| No orphaned-upload cleanup | An image uploaded and then abandoned before saving stays in Cloudinary. Saved-image replacements and package deletions are cleaned up. | S |
| ~~No discount engine~~ | **Done in P3-05:** promo codes resolve active window, target and caps server-side; the discount is stored on the booking and usage is exposed to admins. | — |
| No weekly pricing | `pricePerWeek` is stored but unused (agreed weekly-pricing deferral, separate from fix-plan D3). | S |

---

## 6. Accounts and access

F14 gives the owner a team page: additional accounts with `OWNER`/`ADMIN`/`STAFF` roles can
be created, disabled and reset. Staff handle bookings and see the dashboard; admins also
handle payments and the catalogue; only owners manage accounts. The schema still assumes a
single business (no separate tenant), which is correct for this deployment.

| Gap | Why it matters | Risk | Effort |
|---|---|---|---|
| ~~No staff accounts~~ | **Done in F14:** the owner creates separate `ADMIN` and `STAFF` accounts instead of sharing a password. Disabling an account ends its sessions immediately; the last active owner cannot be demoted or disabled. | — | — |
| Reset email depends on Brevo/Resend | Self-service reset works once `BREVO_API_KEY` (or `RESEND_API_KEY`) and `MAIL_FROM` are configured. Without them the request endpoint returns `503`; the server CLI still works as a fallback. | Low | S |
| Partial session revocation | Logout clears only the current cookie. Password change and reset both bump `Admin.sessionVersion` and revoke every existing session, but there is no per-session list or remote sign-out. | Low | M |
| No two-factor authentication | One password protects all customer and payment data. | Medium | M |
| ~~Admin routes are unthrottled~~ | **Done in P1-04:** an admin-wide IP/session limit sits on top of the route-specific login and booking limits. | — | — |
| ~~No security headers~~ | **Done in P1-04:** Helmet sets HSTS, `X-Content-Type-Options`, frame protection, Referrer-Policy and a conservative CSP on API responses; Caddy adds the static-app headers. | — | — |
| ~~No audit log for catalogue or settings changes~~ | **Done:** equipment, package, offer, blackout and settings writes record the actor plus before/after snapshots. | — | — |

---

## 7. Testing and code quality

No testing or code-quality gaps remain in this section.

**Done in T1:** the `Migrations` job runs the HTTP suite against an empty migrated
database with `PARTYPLAY_REQUIRE_SMOKE_DB=1`, so a missing connection fails the job instead
of skipping. The suite also fires two concurrent requests for the last unit and asserts
one `201` and one `409`.

**Done in T2:** ESLint covers the server, client and tooling files; Prettier is checked in
CI; client tests run in CI; and both workspaces enforce all-source coverage floors. The
current floors are server 58% statements / 44% branches / 47% functions / 58% lines and
client 27% / 19% / 25% / 27%.

---

## 8. Data, reporting and search

| Gap | Why it matters | Risk | Effort |
|---|---|---|---|
| ~~No operational reports or CSV export~~ | **Done in F16:** a manager-only report shows monthly revenue, bookings by status and per-equipment utilisation, with bookings and payments CSVs for the accountant. | — | — |
| ~~Payments list is unpaginated~~ | **Done in P4-01:** booking payment history accepts `page`/`pageSize` and returns pagination meta, with whole-booking paid/refunded totals. | — | — |
| Customers are matched by phone/email but duplicates accumulate | A customer who books with a new number becomes a new row; there is no merge or CRM view. | Low | M |
| ~~No retention or purge policy~~ | **Done in P4-04:** expired/cancelled/rejected requests are anonymised after 18 months, payment records are kept for 7 years, and a schedulable dry-run job is documented in `docs/retention.md`. | — | — |
| Timezone is fixed to Africa/Nairobi | Correct for the business today, hardcoded in date handling; a second location would need configuration. | Low | S |
| Public availability/calendar are unthrottled | Cheap reads, but each hits the database; a crawler can add load. | Low | S |
| In-memory rate limiter | Resets on restart and does not coordinate across instances. Adequate for a single instance; must move to a shared store before scaling out. | Low | M (only when scaling) |

---

## 9. Already agreed as out of scope

From `build-plan.md` §11, kept here so they are not mistaken for oversights:

- WhatsApp / SMS notifications — email notifications are done (F15); the owner still
  follows up by phone where no email is given.
- M-Pesa Daraja and provider-side automated refunds — payments and refunds are recorded by
  hand, though manual refunds now have an auditable workflow (F12).
- Customer accounts — guest booking, no self-service history. Guests can cancel or
  reschedule with the booking code, but cannot sign in or view a booking list.
- ~~Multiple staff accounts~~ **Done in F14** — the owner manages the team from `/admin/team`.
- ~~Discount engine for offers~~ **Done in P3-05** — promo codes and redemption caps.
- ~~Guest-count enforcement for packages (D5)~~ **Done in P3-04**.
- `pricePerWeek` weekly pricing.
- Driver dispatch/tracking, live chat, loyalty, analytics.
- A broader automated test suite beyond pricing, availability and transitions.

Several of these now appear in the tables above because their absence has become visible in
real workflows; the owner can decide which ones to promote.

---

## 10. Recommended order

If the goal is "safe to run the business on", this order gives the most risk reduction per
unit of work:

1. ~~**Operations package** — deploy definition, graceful shutdown, scheduled sweeper,
   nightly backups, basic request logging. *(§2)*~~ **Done in O1.**
2. ~~**Concurrency test in CI** — commit the last-unit test and run the smoke suite in the
   CI job that has Postgres. *(§7)*~~ **Done in T1.**
3. ~~**Maintenance blackout dates** — protects against renting out a broken item.
   *(§4)*~~ **Done in F11.**
4. ~~**Refunds and overpayment policy** — closes the gap between the books and reality.
   *(§3)*~~ **Done in F12.**
5. ~~**Booking edit** — removes the cancel-and-rebook workaround. *(§4)*~~ **Done in F13.**
6. ~~**Staff accounts** — stops password sharing. *(§6)*~~ **Done in F14.**
7. ~~**Notifications** — the biggest labour saving for the owner. *(§5)*~~ **Done in F15.**
8. ~~**Reports and CSV export** — needed at month end. *(§8)*~~ **Done in F16.**

Every item in this order is now done, and the Phase 1–4 remediation closed the security,
payment, booking-rule and retention gaps called out above. The business can run on the
current build; what is left is optional depth — WhatsApp/SMS, off-host backups,
monitoring, receipts/reconciliation, multi-location and the like. Code-quality gates give
new work lint, format and coverage feedback from CI.
