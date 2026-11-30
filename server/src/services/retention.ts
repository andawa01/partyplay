import type { Prisma } from "@prisma/client";

import { db } from "../config/db";

/**
 * Data-retention policy (D4):
 * - Payment and tax records live for seven years. Payments, refunds and the booking
 *   totals they point at are never deleted by this job.
 * - Requests that never became business (rejected, cancelled or expired) lose customer
 *   contact data and free-text notes 18 months after the rental ended.
 * - A customer row is anonymised only when every booking they have is past that window,
 *   so an active customer keeps the name and phone the team needs.
 * - Idempotency keys are deleted once they expire; security audit rows are kept for seven
 *   years.
 */
export const RETENTION_POLICY = {
  requestRetentionMonths: 18,
  financialRetentionYears: 7,
  idempotencyRetentionDays: 30,
} as const;

export const ANONYMISED_CUSTOMER_NAME = "Removed customer";

export interface RetentionReport {
  dryRun: boolean;
  generatedAt: string;
  policy: typeof RETENTION_POLICY;
  cutoffs: {
    requests: string;
    financial: string;
    idempotency: string;
  };
  counts: {
    bookingsAnonymised: number;
    customersAnonymised: number;
    idempotencyKeysDeleted: number;
    auditLogsDeleted: number;
  };
}

function monthsAgo(now: Date, months: number): Date {
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - months);
  return cutoff;
}

function yearsAgo(now: Date, years: number): Date {
  const cutoff = new Date(now);
  cutoff.setFullYear(cutoff.getFullYear() - years);
  return cutoff;
}

function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/**
 * Deletes only rows whose retention window has passed, and anonymises the rest in place.
 * `dryRun` runs the same selection and reports what would change without writing.
 */
export async function runRetention(
  options: { dryRun?: boolean; now?: Date } = {},
): Promise<RetentionReport> {
  const dryRun = options.dryRun ?? false;
  const now = options.now ?? new Date();

  const requestCutoff = monthsAgo(now, RETENTION_POLICY.requestRetentionMonths);
  const financialCutoff = yearsAgo(now, RETENTION_POLICY.financialRetentionYears);
  const idempotencyCutoff = daysAgo(now, RETENTION_POLICY.idempotencyRetentionDays);

  const staleBookingWhere = {
    status: { in: ["REJECTED", "CANCELLED", "EXPIRED"] },
    endDate: { lt: requestCutoff },
  } satisfies Prisma.BookingWhereInput;

  const counts = await db.$transaction(async (tx) => {
    const staleBookings = await tx.booking.findMany({
      where: staleBookingWhere,
      select: { id: true, customerId: true },
    });
    const staleCustomerIds = [...new Set(staleBookings.map((row) => row.customerId))];

    // A customer with one active or recent booking stays identifiable for operations.
    const protectedCustomers =
      staleCustomerIds.length === 0
        ? []
        : await tx.booking.findMany({
            where: {
              customerId: { in: staleCustomerIds },
              NOT: staleBookingWhere,
            },
            select: { customerId: true },
            distinct: ["customerId"],
          });
    const protectedIds = new Set(protectedCustomers.map((row) => row.customerId));
    const anonymisableCustomerIds = staleCustomerIds.filter((id) => !protectedIds.has(id));

    const idempotencyWhere = { expiresAt: { lt: idempotencyCutoff } };
    const auditWhere = { createdAt: { lt: financialCutoff } };

    if (dryRun) {
      return {
        bookingsAnonymised: staleBookings.length,
        customersAnonymised: anonymisableCustomerIds.length,
        idempotencyKeysDeleted: await tx.idempotencyKey.count({ where: idempotencyWhere }),
        auditLogsDeleted: await tx.auditLog.count({ where: auditWhere }),
      };
    }

    const [bookings, customers, idempotency, audit] = await Promise.all([
      staleBookings.length === 0
        ? { count: 0 }
        : tx.booking.updateMany({
            where: { id: { in: staleBookings.map((row) => row.id) } },
            data: {
              notes: null,
              specialRequests: null,
              deliveredBy: null,
              dropoffAddress: null,
              dropoffNotes: null,
              pickupAddress: null,
              pickupNotes: null,
            },
          }),
      anonymisableCustomerIds.length === 0
        ? { count: 0 }
        : tx.customer.updateMany({
            where: { id: { in: anonymisableCustomerIds } },
            data: {
              name: ANONYMISED_CUSTOMER_NAME,
              email: null,
              phone: null,
            },
          }),
      tx.idempotencyKey.deleteMany({ where: idempotencyWhere }),
      tx.auditLog.deleteMany({ where: auditWhere }),
    ]);

    return {
      bookingsAnonymised: bookings.count,
      customersAnonymised: customers.count,
      idempotencyKeysDeleted: idempotency.count,
      auditLogsDeleted: audit.count,
    };
  });

  return {
    dryRun,
    generatedAt: now.toISOString(),
    policy: RETENTION_POLICY,
    cutoffs: {
      requests: requestCutoff.toISOString(),
      financial: financialCutoff.toISOString(),
      idempotency: idempotencyCutoff.toISOString(),
    },
    counts,
  };
}
