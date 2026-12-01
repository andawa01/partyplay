# PartyPlay

PartyPlay is a booking platform for a Kenyan party-equipment rental business. Customers
browse equipment and packages, check live availability, request a booking and follow its
status. The team manages the catalogue, bookings, payments, transport and closures from an
admin console.

The repository is an npm-workspaces monorepo:

```
client/   React 19 + Vite + Tailwind SPA
server/   Express 5 + Prisma + PostgreSQL API
docs/     plans, operations runbook, database notes and the OpenAPI contract
scripts/  production backup helper
```

## Stack

- **API:** TypeScript, Express 5, Prisma 6, PostgreSQL 17, Zod validation
- **Web:** React 19, TypeScript, Vite, TanStack Query, Tailwind CSS, Radix UI
- **Auth:** HttpOnly JWT session cookie + double-submit CSRF token, role-based access
- **Integrations:** Cloudinary (images), Resend (email), M-Pesa Daraja-shaped simulation

## Quick start

Prerequisites: Node.js 22+, npm 10+, Docker (for the local database).

```bash
# 1. Install workspace dependencies
npm install

# 2. Start PostgreSQL on localhost:5433
docker compose up -d db

# 3. Configure the API. JWT_SECRET must be at least 32 characters.
cp server/.env.example server/.env
# edit server/.env and set JWT_SECRET (openssl rand -hex 32)
# and ADMIN_PASSWORD (the seed creates owner@partyplay.co.ke with it)

# 4. Create the schema and seed the catalogue
cd server
npm run db:migrate
npm run db:seed
cd ..

# 5. Run both apps in separate terminals
npm run dev:server     # http://localhost:4000
npm run dev:client     # http://localhost:5173
```

The Vite dev server proxies `/api` to `http://localhost:4000`, so the browser and the API
share an origin and the session cookie works without CORS changes.

`db:seed` creates the catalogue and, when `ADMIN_PASSWORD` is set, the
`owner@partyplay.co.ke` account. To create a different owner after migrations:

```bash
cd server
ADMIN_EMAIL=owner@example.com ADMIN_PASSWORD='a-strong-password' npm run admin:create
```

The command refuses a weak or missing password and never overwrites an existing account.

## Environment

All API settings live in `server/.env`; the template documents every variable. The ones
that matter for local setup:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string. Compose uses `localhost:5433`. |
| `PORT` | API port. Defaults to `4000`. |
| `CLIENT_URL` | Allowed browser origin for CORS and links. Defaults to `http://localhost:5173`. |
| `JWT_SECRET` | Signs the admin session cookie. **Required, 32+ characters.** |
| `ADMIN_SESSION_HOURS` | Session lifetime. Defaults to 12. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Used by `admin:create`. The seed only needs `ADMIN_PASSWORD`. |
| `CLOUDINARY_*` | Image upload signing. Uploads are disabled without it. |
| `RESEND_API_KEY` / `MAIL_FROM` | Password-reset and booking email. Email is skipped when unset. |
| `MPESA_CALLBACK_SECRET` | Token required by the M-Pesa callback in production. |
| `RETENTION_INTERVAL_HOURS` | How often the retention job runs. Defaults to 24. |

Production uses `.env.production.example` and `docker-compose.prod.yml`; see
[docs/operations.md](docs/operations.md).

## Scripts

Run from the repository root unless noted.

| Command | What it does |
|---|---|
| `npm run dev:server` | API with nodemon + ts-node. |
| `npm run dev:client` | Vite dev server. |
| `npm run build` | Build the client and compile the server. |
| `npm run typecheck` | TypeScript in both workspaces. |
| `npm run lint` | ESLint with zero warnings allowed. |
| `npm run format:check` | Prettier check. `npm run format` writes. |
| `cd server && npm test` | Server unit + HTTP smoke tests (needs the database). |
| `cd client && npm test` | Client component/unit tests. |
| `npm run test:coverage` | Coverage for both workspaces. |
| `cd server && npm run db:migrate` | Create/apply a migration in development. |
| `cd server && npm run db:migrate:deploy` | Apply committed migrations in production. |
| `cd server && npm run db:seed` | Idempotent catalogue/owner seed. |
| `cd server && npm run job:expire-holds` | Expire overdue pending bookings once. |
| `cd server && npm run job:retention` | Apply the retention policy once. |
| `cd server && npm run job:retention:dry` | Report what retention would change. |

## Architecture

```
Browser ── /api proxy ──> Express app
                           ├── middleware: request id, security headers, CORS,
                           │   cookies, JSON, CSRF, rate limits
                           ├── routes: public, auth, admin
                           ├── controllers: parse Zod input, call a service
                           ├── services: business rules + Prisma transactions
                           └── PostgreSQL
```

- **Routes** only wire middleware and controllers; the admin router applies one
  `requireAdmin` guard to the whole surface.
- **Controllers** validate params/body/query with Zod and choose the HTTP status. They do
  not contain business rules.
- **Services** own transactions, locking and invariants: stock holds, lead time, closures,
  guest limits, discounts, payments and audit snapshots.
- **Prisma** is the only database access layer. Migrations are committed under
  `server/prisma/migrations` and applied with `prisma migrate deploy`.
- **Client data** goes through TanStack Query hooks in `client/src/hooks`; `apiFetch` is the
  single HTTP entry point and handles the cookie, CSRF header and error envelope.

Booking availability is computed from confirmed bookings plus blackouts and closures; a
pending booking also holds stock until `holdExpiresAt`. Writes that consume stock take one
PostgreSQL advisory lock per equipment id (in sorted order) and retry serialization
failures, which prevents overselling mixed equipment sets.

## Authentication and roles

1. `POST /api/auth/login` checks the password (with per-account lockout), bumps nothing,
   and sets:
   - `pt_sess` — HttpOnly, SameSite=Lax session JWT containing the admin id and
     `sessionVersion`.
   - `pp_csrf` — readable double-submit token.
2. The SPA reads `pp_csrf` and sends it as `X-CSRF-Token` on every `POST`, `PUT`, `PATCH`
   and `DELETE`. The server rejects a missing or mismatched token with
   `403 CSRF_INVALID`. If the cookie is stale, the client bootstraps a new one with a safe
   GET and retries once.
3. `requireAdmin` validates the cookie, reloads the account and compares `sessionVersion`.
   Changing or resetting a password increments it, so every other session is revoked
   immediately.
4. Roles: `OWNER` manages team accounts; `OWNER`/`ADMIN` manage money, catalogue and
   settings; `STAFF` can read the catalogue and handle bookings.

Public booking and guest-change endpoints do not use admin auth. A customer proves
ownership with the booking code plus the phone number on the booking.

## API conventions

- **Base path:** unversioned `/api`. This is the deliberate MVP contract (decision D6);
  there is no `/api/v1` alias. Introducing versioning later is a breaking-change exercise,
  not a drop-in mount.
- **Success envelope:** `{ "data": ... }`, with an optional `meta` object for lists and
  aggregates: `{ "data": [], "meta": { "total", "page", "pageSize", "totalPages" } }`.
- **Error envelope:** `{ "error": "message", "code": "MACHINE_CODE", "details"?: ... }`.
  Validation errors use `VALIDATION_ERROR` with flattened Zod details.
- **Pagination:** list endpoints accept `page` (>= 1, default 1) and `pageSize`
  (1–100) and return the pagination `meta` above. This applies to equipment, bookings,
  payments, offers, packages, categories and transport providers. The default page size
  is 100, except public equipment and the admin booking board, which default to 20.
- **Idempotency:** booking creation and payment recording accept `Idempotency-Key`
  (8–128 URL-safe characters). A replay returns the original response; the same key with a
  different body returns `409`.
- **Exceptions to the JSON envelope:** `GET /api/health` returns `{ status, service }` for
  the container health check; report CSV export returns a file; the M-Pesa callback returns
  Daraja's `{ ResultCode, ResultDesc }`; `204` responses have no body.

The hand-written OpenAPI 3 contract is [docs/openapi.yaml](docs/openapi.yaml). It covers
the public API and every current admin route.

## Data retention

Payment, refund and booking financial records are kept for **7 years**. Rejected,
cancelled and expired requests are anonymised **18 months** after the rental ends, and a
customer is anonymised only when they have no recent/active booking. The schedulable job,
dry-run mode and backup implications are documented in
[docs/retention.md](docs/retention.md).

## Testing and CI

- Server: Vitest unit tests plus HTTP smoke tests against a real PostgreSQL database. The
  global setup probes the database and skips the HTTP suites when it is unavailable.
- Client: Vitest + Testing Library.
- CI runs `npm run lint`, `npm run format:check`, `npm run typecheck`,
  `npm test --workspace server`, and the client tests.

## More documentation

- [docs/openapi.yaml](docs/openapi.yaml) — complete API contract (public + admin)
- [docs/operations.md](docs/operations.md) — production deploy, backups, restore, logging
- [docs/retention.md](docs/retention.md) — retention policy and job
- [docs/database-spec.md](docs/database-spec.md) — schema intent
- [docs/fix-plan.md](docs/fix-plan.md) — remediation plan and decisions
- [docs/production-readiness-2026-11-30.md](docs/production-readiness-2026-11-30.md) — business-logic pass and go-live findings

## License

MIT — see [LICENSE](LICENSE).
