# Retention and purge policy

**Decision:** D4 — keep payment/tax records for **7 years**; anonymise expired,
cancelled and rejected requests **18 months** after the rental ended.

The job lives in `server/src/jobs/retention.ts` and the policy itself in
`server/src/services/retention.ts`. It never deletes a payment, refund or booking total.

---

## 1. What the job does

| Data | Rule |
|---|---|
| Booking contact/free text (`notes`, `specialRequests`, `deliveredBy`, pickup/drop-off addresses and notes) | Cleared when the booking is `REJECTED`, `CANCELLED` or `EXPIRED` and its `endDate` is more than 18 months ago. |
| Customer name, email, phone | Replaced with `Removed customer` / `null` only when **every** booking that customer has is past the same 18-month window. A customer with one active or recent booking keeps their details. |
| Payment, PaymentRefund, Booking amounts | Never deleted. Retained for 7 years for tax and dispute handling. |
| Expired `IdempotencyKey` rows | Deleted after 30 days. |
| `AuditLog` rows | Deleted after 7 years. |
| Offer redemptions, booking items, packages, stock history | Retained with the booking; they contain no customer contact data. |

The booking code remains, so support can still answer questions about an old request
without exposing who made it.

## 2. Dry run

Always run a dry run first. It uses the same selection and prints what would change:

```bash
cd server
npm run job:retention:dry
```

The output is one JSON report:

```json
{
  "dryRun": true,
  "generatedAt": "2026-11-30T09:00:00.000Z",
  "policy": { "requestRetentionMonths": 18, "financialRetentionYears": 7, "idempotencyRetentionDays": 30 },
  "cutoffs": { "requests": "...", "financial": "...", "idempotency": "..." },
  "counts": { "bookingsAnonymised": 0, "customersAnonymised": 0, "idempotencyKeysDeleted": 0, "auditLogsDeleted": 0 }
}
```

In production:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml \
  run --rm retention node server/dist/jobs/retention.js --dry-run
```

## 3. Running it

The production compose stack includes a `retention` service. It runs once at start and
then every `RETENTION_INTERVAL_HOURS` (default 24). Logs show one JSON report per pass:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml logs -f retention
```

Manual one-off runs:

```bash
cd server
npm run job:retention          # apply
npm run job:retention:dry      # report only
```

If you schedule it outside compose, run `npm run job:retention:prod` from cron or a
systemd timer, after the API has applied migrations.

## 4. Backups and retention

Retention is not a backup strategy, and backups are not exempt from retention.

- The `backup` service writes a compressed dump every 24 hours into the `pgbackups`
  volume and keeps 14 days by default. Dumps taken before an anonymisation still contain
  the old personal data until they rotate out. Shorten `BACKUP_RETENTION_DAYS` if 14 days
  of pre-anonymisation data is not acceptable for your privacy posture.
- Copy dumps off-host as a separate operational step. An on-host dump does not survive
  losing the host.
- When restoring an older dump, run the retention job immediately afterwards (dry run,
  then apply) so restored personal data is anonymised again.
- Do not run `docker compose down -v`; it deletes `pgdata` and `pgbackups`.
- Rehearse a restore into a disposable database before relying on it. See
  [operations.md](./operations.md) §5.

## 5. Verifying

```bash
cd server
npm test
```

`server/src/retention.test.ts` covers the dry-run, the anonymisation, and the rule that a
customer with a recent booking is not anonymised. The suite needs the local database, the
same as the other smoke tests.
