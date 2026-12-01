# Production-readiness pass — 30 November 2026

This is a record of a live business-logic pass against the local PartyPlay stack. It is
not a substitute for a staging deployment or a browser end-to-end suite. The owner login
was verified; the password is deliberately not recorded here.

- **Owner login:** `owner@partyplay.co.ke` — passed (HTTP 200, role `OWNER`)
- **API:** local `http://localhost:4000`, plus a clean second instance on `4001` for
  rate-limit-isolated checks
- **Database:** local PostgreSQL 17 on port `5433`
- **Client:** local Vite dev server on `5173`; production build passed
- **Data created:** 10 equipment items, 8 bookings (6 main scenarios + 2 edge cases)

## Verdict

The core booking, inventory, payment, refund, guest-action and reporting logic works.
The application is **not ready to call production-complete** until the email delivery
blocker and the no-code offer mismatch are resolved or explicitly accepted. Live M-Pesa
is still a deliberate implementation gap, not a completed integration.

## Test data created

### Equipment

All 10 items were created through the admin API, given stock through the inventory
endpoint, and appeared in the public equipment list. Total catalogue count is now 15
(5 seeded + 10 QA).

| Equipment | Stock | Daily price | Category |
|---|---:|---:|---|
| Deluxe Bounce Castle | 3 | KES 12,000 | Combo Castles |
| Tropical Combo Castle | 3 | KES 13,500 | Combo Castles |
| Mini Bounce Castle | 4 | KES 8,000 | Small Castles |
| Banquet Chair Set | 20 | KES 1,200 | Chairs |
| Round Banquet Table | 15 | KES 800 | Tables |
| Cocktail Table Set | 10 | KES 1,500 | Tables |
| PA Speaker System | 5 | KES 3,500 | Sound Systems |
| Wireless Microphone Set | 6 | KES 1,800 | Sound Systems |
| LED Party Lighting Kit | 4 | KES 2,500 | Sound Systems |
| Fog Machine | 2 | KES 2,000 | Sound Systems |

### Bookings

| Code | Scenario | Status | Total | Paid |
|---|---|---|---:|---:|
| `PP-VSRYB4` | Equipment only, collection, idempotent create, partial refund | CONFIRMED | 28,800 | 27,800 |
| `PP-XESDBG` | Package + `FIRST10` + delivery + transport + M-Pesa | CONFIRMED | 14,550 | 14,550 |
| `PP-7IKSF2` | Two-day premium package, rejected | REJECTED | 18,900 | 0 |
| `PP-PHKQIP` | Sound and lighting, admin cancelled | CANCELLED | 15,600 | 0 |
| `PP-JNPGTS` | Mixed furniture, guest reschedule then guest cancel | CANCELLED | 22,200 | 0 |
| `PP-ZP7PZO` | Garden package, confirmed and unpaid | CONFIRMED | 4,400 | 0 |
| `PP-W2334C` | Three castles at exact stock limit | PENDING | 72,000 | 0 |
| `PP-3FCIP3` | Same customer phone after a cancellation | PENDING | 4,000 | 0 |

These are QA records in the local development database. They are not production data and
are not part of the committed application.

## What passed

- Owner login and authenticated admin reads/writes.
- Create equipment, set stock, and see the items in the public catalogue.
- Price a package + equipment combination and store the calculated total server-side.
- `FIRST10` promo code: 10% discount on a package booking.
- Idempotent booking create: replay returned the same code; changed body returned
  `409 IDEMPOTENCY_KEY_REUSED`.
- Package guest count required (`400` when missing) and package minimum enforced.
- Stock conflict within the maximum quantity returned `409 CONFLICT` with per-item
  shortage detail; requesting the exact available quantity succeeded.
- Business closure blocked a booking with a clear `400` message; the closure was deleted
  afterwards.
- Admin confirm, reject and cancel; illegal `REJECTED -> CONFIRMED` returned
  `409 INVALID_TRANSITION`.
- Manual payment, overpayment rejection, settlement and partial refund. Paid amount,
  balance and `paymentStatus` recalculated correctly.
- M-Pesa STK simulation, success callback, and duplicate callback handling
  (`duplicate: true`, no second payment).
- Guest reschedule, one-reschedule cap, phone mismatch protection (`404`, intentional
  non-enumeration) and guest cancellation.
- CSRF protection on an admin mutation (`403 CSRF_INVALID`).
- Cloudinary upload signature (`200`).
- Dashboard totals, revenue report, bookings CSV and payments CSV.
- `npm run lint`, `npm run typecheck`, `npm run build` and **144/144** server tests.

## Findings and where the error is

### P0 — Email delivery is failing

**Where:** `server/src/lib/email.ts` → `sendEmail()`, called from
`server/src/services/notifications.ts`.

The local `MAIL_FROM` uses a `gmail.com` address. Resend rejects it because the sender
domain is not verified:

```text
Resend rejected the email: The gmail.com domain is not verified.
Please, add and verify your domain on https://resend.com/domains
```

This affects:

- customer booking acknowledgement,
- owner new-booking alert,
- booking confirmation/rejection/cancellation emails,
- password-reset emails.

The API still returns `201`, and notification failures are logged only. A customer or
owner will believe the email was sent when nothing was delivered. This is a go-live
blocker if email is part of the launch promise.

**Fix before launch:** verify a real domain in Resend, set
`MAIL_FROM="PartyPlay <no-reply@partyplay.co.ke>"` (or the verified domain), send a test
to a real mailbox, and monitor notification failures. Consider an outbox/retry path so a
provider outage is visible rather than console-only.

### P0/P1 — No-code offers are shown but never applied

**Where:** `server/src/services/bookings.ts` only calls `resolveOffer()` when the customer
submits `offerCode`. `Offer.code` is nullable and the schema comments call `null`
"automatic", but there is no automatic-offer selection path.

Evidence from the pass:

- Active `festive-package-offer`: KES 2,000 off all packages, no code.
- `PP-7IKSF2` premium package: subtotal 18,900, discount `0.00`.
- `PP-ZP7PZO` garden package: subtotal 4,400, discount `0.00`.
- `PP-XESDBG` with code `FIRST10`: discount applied correctly.

The public offers page therefore advertises discounts the booking flow will not honour.
The comments in `server/src/services/offers.ts` and `server/src/seed.ts` still say offers
are "display-only", which is stale after P3-05 and compounds the confusion.

**Fix options:** (a) auto-apply the best eligible no-code offer when no code is supplied,
with the same cap/redemption rules; or (b) require a code and hide/remove no-code offers
from the public list. Decide before launch; do not leave the current promise mismatch.

### P1 — Live M-Pesa is not implemented

The STK simulation and callback logic work, but there are no Daraja consumer credentials
or production provider in the codebase. `NODE_ENV=production` correctly disables the
simulation endpoints, so a production deployment will refuse simulated payments rather
than accidentally accepting them. If online M-Pesa is promised at launch, the live
Daraja integration is still missing; if payments are recorded manually, document that
clearly in customer-facing copy.

### P1 — Notification and job observability is thin

Email failures are console-only and do not create an admin-visible alert or retry.
Hold expiry and retention jobs also depend on container scheduling and logs. External
error tracking and uptime alerting are still listed as operational gaps in
`docs/backend-gaps.md` and `docs/operations.md`.

### P2 — Error-code consistency

- Requesting more than `maxQuantity` returns `400 BAD_REQUEST` (for example, 99 of an
  item with a maximum of 10).
- Requesting within the maximum but beyond available stock returns
  `409 CONFLICT` with shortage details.

Both are defensible, but the client must handle both. The second guest reschedule also
returns `400` rather than `409`; the cap is correctly enforced, but API consumers cannot
treat all "state conflict" cases uniformly.

### P2 — Client bundle warning

The production build succeeds, but the main client chunk is about **605 kB** and Vite
warns that chunks exceed 500 kB. This is not a functional failure, but it is a mobile
performance risk on the Kenyan network profile. Route-level splitting already exists;
review the remaining shared vendor chunk before launch.

### Deployment check — proxy trust

The API rate limiter keys on `req.ip`. `docker-compose.prod.yml` correctly sets
`TRUST_PROXY_HOPS: "1"` for Caddy. Any deployment that bypasses that compose file must
set the same value; otherwise every customer appears to come from the proxy IP and the
10-requests-per-15-minutes public booking limit becomes a global limit. The limiter is
in-memory and single-instance; moving to multiple API replicas needs a shared store.

## Not verified

- No browser/UI end-to-end pass was run. The client production build and the API contract
  were checked, but form interactions, responsive layout and browser console errors were
  not exercised.
- No real Resend delivery, real M-Pesa/Daraja request, real Cloudinary upload, SMS or
  WhatsApp message was sent. Cloudinary signing returned a valid signature only.
- No staging restore, load test or concurrent booking stress test was run.
- Backups are on-host only; off-site copying remains an operational step.

## Minimum go-live checklist

- [ ] Verify the Resend sending domain and set a real `MAIL_FROM`.
- [ ] Test booking acknowledgement, status email and password reset to a real inbox.
- [ ] Decide and implement the no-code offer behaviour.
- [ ] Either launch with manual payments only or complete the Daraja integration.
- [ ] Run the production compose stack with the production env file and HTTPS.
- [ ] Confirm `TRUST_PROXY_HOPS=1` in the deployed configuration.
- [ ] Configure external uptime/error alerting and copy backups off-host.
- [ ] Run a browser pass over public booking, owner login, catalogue, booking detail,
  payment, refund and reports.
- [ ] Remove or label the QA catalogue/bookings before any customer-facing demo.
