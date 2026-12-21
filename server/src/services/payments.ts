import { Prisma } from "@prisma/client";

import { db } from "../config/db";
import { badRequest, conflict, notFound } from "../lib/api-error";
import { money } from "../lib/money";
import { paginationArgs, paginationMeta, type PaginationQuery } from "../lib/pagination";
import { normalizeKenyanPhone } from "../lib/phone";
import type {
  CreatePaymentInput,
  RefundPaymentInput,
  UpdatePaymentInput,
} from "../schemas/payments";
import { recordAudit, type AuditContext } from "./audit";
import {
  claimIdempotency,
  completeIdempotency,
  hashRequest,
  releaseIdempotency,
} from "./idempotency";

/**
 * Payments (F9) and refunds (F12). `Booking.paidAmount` is a cache of
 * PAID/REFUNDED payment rows minus refund rows, so it is always recomputed inside the
 * same transaction as the change — never incremented, which would drift the moment a
 * payment is edited, refunded or deleted.
 *
 * Policy: a payment may not exceed the outstanding balance. Money that has to go back
 * is recorded as a refund against the original paid payment, never by editing history.
 */

export type DerivedPaymentStatus = "UNPAID" | "PARTIALLY_PAID" | "PAID";

/** D2: derived from the amount, never stored, so it cannot disagree with the rows. */
export function derivePaymentStatus(paidAmount: number, totalAmount: number): DerivedPaymentStatus {
  if (paidAmount <= 0) {
    return "UNPAID";
  }
  if (paidAmount < totalAmount) {
    return "PARTIALLY_PAID";
  }
  return "PAID";
}

const refundFields = {
  id: true,
  amount: true,
  reason: true,
  reference: true,
  refundedAt: true,
  createdAt: true,
  refundedBy: { select: { id: true, name: true, email: true } },
} satisfies Prisma.PaymentRefundSelect;

const paymentFields = {
  id: true,
  bookingId: true,
  amount: true,
  method: true,
  status: true,
  providerRef: true,
  description: true,
  paidAt: true,
  createdAt: true,
  updatedAt: true,
  paidBy: { select: { id: true, name: true, email: true } },
  payerPhone: true,
  checkoutRequestId: true,
  merchantRequestId: true,
  resultCode: true,
  resultDesc: true,
  mpesaReceiptNumber: true,
  callbackReceivedAt: true,
  refunds: {
    select: refundFields,
    orderBy: { createdAt: "asc" },
  },
} satisfies Prisma.PaymentSelect;

type PaymentRow = Prisma.PaymentGetPayload<{ select: typeof paymentFields }>;

function refundedAmount(payment: { refunds: Array<{ amount: Prisma.Decimal }> }): Prisma.Decimal {
  return payment.refunds.reduce((sum, refund) => sum.plus(refund.amount), new Prisma.Decimal(0));
}

/** Safe audit shape: amounts and references only, never customer or card data. */
function auditPayment(payment: {
  id: string;
  bookingId: string;
  amount: Prisma.Decimal;
  method: string;
  status: string;
  providerRef: string | null;
  paidAt: Date | null;
  mpesaReceiptNumber?: string | null;
  checkoutRequestId?: string | null;
}) {
  return {
    id: payment.id,
    bookingId: payment.bookingId,
    amount: money(payment.amount),
    method: payment.method,
    status: payment.status,
    providerRef: payment.providerRef,
    paidAt: payment.paidAt?.toISOString() ?? null,
    mpesaReceiptNumber: payment.mpesaReceiptNumber ?? null,
    checkoutRequestId: payment.checkoutRequestId ?? null,
  };
}

function toPayment(row: PaymentRow) {
  const refunded = refundedAmount(row);
  const refundable = row.amount.minus(refunded);

  return {
    ...row,
    amount: money(row.amount),
    paidAt: row.paidAt?.toISOString() ?? null,
    callbackReceivedAt: row.callbackReceivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    refundedAmount: money(refunded),
    refundableAmount: money(refundable.isNegative() ? new Prisma.Decimal(0) : refundable),
    refunds: row.refunds.map((refund) => ({
      ...refund,
      amount: money(refund.amount),
      refundedAt: refund.refundedAt.toISOString(),
      createdAt: refund.createdAt.toISOString(),
    })),
  };
}

const bookingPaymentFields = {
  id: true,
  code: true,
  status: true,
  totalAmount: true,
  paidAmount: true,
} satisfies Prisma.BookingSelect;

type BookingPaymentRow = Prisma.BookingGetPayload<{ select: typeof bookingPaymentFields }>;

/** The payment view of a booking, shared by every endpoint that touches money. */
function paymentSummary(booking: BookingPaymentRow) {
  const outstanding = booking.totalAmount.minus(booking.paidAmount);
  const amountDue = outstanding.isNegative() ? new Prisma.Decimal(0) : outstanding;
  const surplus = booking.paidAmount.minus(booking.totalAmount);
  const overpaidBy = surplus.isNegative() ? new Prisma.Decimal(0) : surplus;

  return {
    id: booking.id,
    code: booking.code,
    status: booking.status,
    totalAmount: money(booking.totalAmount),
    paidAmount: money(booking.paidAmount),
    amountDue: money(amountDue),
    overpaidBy: money(overpaidBy),
    paymentStatus: derivePaymentStatus(Number(booking.paidAmount), Number(booking.totalAmount)),
  };
}

async function loadBooking(
  client: Prisma.TransactionClient | typeof db,
  bookingId: string,
): Promise<BookingPaymentRow> {
  const booking = await client.booking.findUnique({
    where: { id: bookingId },
    select: bookingPaymentFields,
  });

  if (!booking) {
    throw notFound(`Booking "${bookingId}" was not found`);
  }

  return booking;
}

/**
 * Serializes payment writes for one booking. The namespace prefix keeps this lock from
 * colliding with the equipment advisory locks used by bookings and blackouts.
 */
async function lockBooking(tx: Prisma.TransactionClient, bookingId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`payment:${bookingId}`}))`;
}

/** No new payment may take the booking past its total. Overpayment is rejected, not credited. */
function assertCanAcceptPayment(booking: BookingPaymentRow, amount: Prisma.Decimal): void {
  // P3-03: a cancelled, rejected or expired booking is closed to new money.
  if (["CANCELLED", "REJECTED", "EXPIRED"].includes(booking.status)) {
    throw conflict("A closed booking cannot accept a payment", {
      bookingStatus: booking.status,
    });
  }

  const outstanding = booking.totalAmount.minus(booking.paidAmount);
  const amountDue = outstanding.isNegative() ? new Prisma.Decimal(0) : outstanding;

  if (amount.gt(amountDue)) {
    throw conflict("Payment exceeds the outstanding balance", {
      amount: money(amount),
      amountDue: money(amountDue),
      paidAmount: money(booking.paidAmount),
      totalAmount: money(booking.totalAmount),
    });
  }
}

/** Sum of collected money minus refunds, clamped at zero if legacy data is inconsistent. */
async function recomputePaidAmount(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<Prisma.Decimal> {
  const [payments, refunds] = await Promise.all([
    tx.payment.aggregate({
      where: { bookingId, status: { in: ["PAID", "REFUNDED"] } },
      _sum: { amount: true },
    }),
    tx.paymentRefund.aggregate({
      where: { payment: { bookingId } },
      _sum: { amount: true },
    }),
  ]);

  const gross = payments._sum.amount ?? new Prisma.Decimal(0);
  const refunded = refunds._sum.amount ?? new Prisma.Decimal(0);
  const net = gross.minus(refunded);
  const paidAmount = net.isNegative() ? new Prisma.Decimal(0) : net;

  await tx.booking.update({ where: { id: bookingId }, data: { paidAmount } });
  return paidAmount;
}

/** Books one refund against a paid payment and marks the payment REFUNDED when covered. */
async function insertRefund(
  tx: Prisma.TransactionClient,
  paymentId: string,
  input: RefundPaymentInput,
  adminId: string,
) {
  const basic = await tx.payment.findUnique({
    where: { id: paymentId },
    select: { bookingId: true },
  });

  if (!basic) {
    throw notFound(`Payment "${paymentId}" was not found`);
  }

  await lockBooking(tx, basic.bookingId);

  const payment = await tx.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      amount: true,
      status: true,
      booking: { select: bookingPaymentFields },
      refunds: { select: { amount: true } },
    },
  });

  if (!payment) {
    throw notFound(`Payment "${paymentId}" was not found`);
  }

  if (payment.status !== "PAID") {
    throw conflict("Only a paid payment can be refunded", {
      paymentStatus: payment.status,
    });
  }

  const refunded = refundedAmount(payment);
  const refundable = payment.amount.minus(refunded);
  const amount = new Prisma.Decimal(input.amount.toFixed(2));

  if (amount.gt(refundable)) {
    throw badRequest("Refund exceeds the unrefunded amount on this payment", {
      amount: money(amount),
      refundableAmount: money(refundable),
      refundedAmount: money(refunded),
      paymentAmount: money(payment.amount),
    });
  }

  const refund = await tx.paymentRefund.create({
    data: {
      paymentId,
      amount,
      reason: input.reason.trim(),
      reference: input.reference ?? null,
      refundedAt: input.refundedAt ? new Date(input.refundedAt) : new Date(),
      refundedById: adminId,
    },
    select: {
      id: true,
      amount: true,
      reason: true,
      reference: true,
      refundedAt: true,
      refundedById: true,
    },
  });

  const nextRefunded = refunded.plus(amount);
  if (nextRefunded.equals(payment.amount)) {
    await tx.payment.update({ where: { id: paymentId }, data: { status: "REFUNDED" } });
  }

  const paidAmount = await recomputePaidAmount(tx, basic.bookingId);
  const updated = await tx.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: paymentFields,
  });

  return {
    payment: updated,
    booking: { ...payment.booking, paidAmount },
    refund,
  };
}

export type PaymentCreationResponse = {
  statusCode: number;
  body: {
    data: {
      payment: ReturnType<typeof toPayment>;
      booking: ReturnType<typeof paymentSummary>;
    };
  };
  replayed: boolean;
};

/**
 * Records a payment. Cash, M-Pesa and bank transfers are PAID immediately when the caller
 * supplies `paidAt`; MANUAL/OTHER start PENDING and are confirmed with PATCH.
 *
 * An Idempotency-Key makes a retried POST replay the original payment instead of adding a
 * second row for the same money.
 */
export async function recordPayment(
  bookingId: string,
  input: CreatePaymentInput,
  adminId: string,
  idempotency?: { key: string },
  auditContext: AuditContext = {},
): Promise<PaymentCreationResponse> {
  const claim = idempotency
    ? await claimIdempotency({
        key: idempotency.key,
        scope: `payment.create:${bookingId}`,
        requestHash: hashRequest(input),
        actorType: "ADMIN",
        actorId: adminId,
      })
    : null;

  if (claim?.kind === "replay") {
    return {
      statusCode: claim.statusCode,
      body: claim.body as PaymentCreationResponse["body"],
      replayed: true,
    };
  }

  try {
    const result = await db.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await loadBooking(tx, bookingId);

      const amount = new Prisma.Decimal(input.amount.toFixed(2));
      assertCanAcceptPayment(booking, amount);

      const settlesImmediately =
        (input.method === "CASH" || input.method === "MPESA" || input.method === "BANK_TRANSFER") &&
        input.paidAt !== undefined &&
        input.paidAt !== null;

      const payment = await tx.payment.create({
        data: {
          bookingId,
          amount,
          method: input.method,
          status: settlesImmediately ? "PAID" : "PENDING",
          providerRef: input.providerRef ?? null,
          description: input.description ?? null,
          paidAt: input.paidAt ? new Date(input.paidAt) : null,
          paidById: adminId,
        },
        select: paymentFields,
      });

      const paidAmount = await recomputePaidAmount(tx, bookingId);
      const withPaidAmount = { ...booking, paidAmount };

      if (claim?.kind === "claimed") {
        await completeIdempotency(tx, claim.id, {
          statusCode: 201,
          body: {
            data: {
              payment: toPayment(payment),
              booking: paymentSummary(withPaidAmount),
            },
          },
        });
      }

      return { payment, booking: withPaidAmount };
    });

    await recordAudit(
      {
        actorType: "ADMIN",
        actorId: adminId,
        action: "payment.created",
        entityType: "Payment",
        entityId: result.payment.id,
        metadata: {
          bookingId,
          before: null,
          after: auditPayment(result.payment),
        },
      },
      auditContext,
    );

    return {
      statusCode: 201,
      body: {
        data: {
          payment: toPayment(result.payment),
          booking: paymentSummary(result.booking),
        },
      },
      replayed: false,
    };
  } catch (error) {
    if (claim?.kind === "claimed") {
      await releaseIdempotency(claim.id);
    }
    throw error;
  }
}

export type MpesaAttemptInput = {
  amount: number;
  payerPhone: string;
  merchantRequestId: string;
  checkoutRequestId: string;
  description?: string | null;
};

export type MpesaAttemptResult = {
  payment: ReturnType<typeof toPayment>;
  booking: ReturnType<typeof paymentSummary>;
};

/**
 * Creates the PENDING payment behind an STK push. The provider module owns the Daraja
 * envelope; this function owns the money row, the balance check and the audit trail.
 */
export async function createMpesaPaymentAttempt(
  bookingId: string,
  input: MpesaAttemptInput,
  adminId: string,
  auditContext: AuditContext = {},
  idempotency?: { claimId: string; responseStatus: number; responseBody: unknown },
): Promise<MpesaAttemptResult> {
  const result = await db.$transaction(async (tx) => {
    await lockBooking(tx, bookingId);
    const booking = await loadBooking(tx, bookingId);
    const amount = new Prisma.Decimal(input.amount.toFixed(2));
    assertCanAcceptPayment(booking, amount);

    const payment = await tx.payment.create({
      data: {
        bookingId,
        amount,
        method: "MPESA",
        status: "PENDING",
        providerRef: input.checkoutRequestId,
        description: input.description ?? "M-Pesa STK push",
        paidById: adminId,
        payerPhone: input.payerPhone,
        checkoutRequestId: input.checkoutRequestId,
        merchantRequestId: input.merchantRequestId,
      },
      select: paymentFields,
    });

    const paidAmount = await recomputePaidAmount(tx, bookingId);
    const withPaidAmount = { ...booking, paidAmount };

    if (idempotency) {
      await completeIdempotency(tx, idempotency.claimId, {
        statusCode: idempotency.responseStatus,
        body: idempotency.responseBody,
      });
    }

    return { payment, booking: withPaidAmount };
  });

  await recordAudit(
    {
      actorType: "ADMIN",
      actorId: adminId,
      action: "payment.created",
      entityType: "Payment",
      entityId: result.payment.id,
      metadata: {
        bookingId,
        source: "mpesa.stkpush",
        before: null,
        after: auditPayment(result.payment),
      },
    },
    auditContext,
  );

  return {
    payment: toPayment(result.payment),
    booking: paymentSummary(result.booking),
  };
}

export type MpesaCallbackSettlement = {
  checkoutRequestId: string;
  merchantRequestId: string;
  resultCode: number;
  resultDesc: string;
  receiptNumber?: string | null;
  callbackAmount?: number | null;
  payerPhone?: string | null;
  transactionDate?: Date | null;
  rawCallback: Prisma.InputJsonValue;
};

export type MpesaCallbackResult = MpesaAttemptResult & { duplicate: boolean };

/**
 * Settles the PENDING payment for one checkout. Duplicate callbacks return the already
 * terminal row without changing money or writing a second audit event.
 */
export async function applyMpesaCallback(
  input: MpesaCallbackSettlement,
  auditContext: AuditContext = {},
): Promise<MpesaCallbackResult> {
  const result = await db.$transaction(async (tx) => {
    const initial = await tx.payment.findUnique({
      where: { checkoutRequestId: input.checkoutRequestId },
      select: { id: true, bookingId: true, status: true },
    });

    if (!initial) {
      throw notFound(`No payment matches CheckoutRequestID "${input.checkoutRequestId}"`);
    }

    await lockBooking(tx, initial.bookingId);

    const existing = await tx.payment.findUnique({
      where: { id: initial.id },
      select: {
        id: true,
        bookingId: true,
        amount: true,
        method: true,
        status: true,
        providerRef: true,
        paidAt: true,
        payerPhone: true,
        mpesaReceiptNumber: true,
        checkoutRequestId: true,
        booking: { select: bookingPaymentFields },
        refunds: { select: { amount: true } },
      },
    });

    if (!existing) {
      throw notFound(`No payment matches CheckoutRequestID "${input.checkoutRequestId}"`);
    }

    const terminal =
      existing.status === "PAID" || existing.status === "FAILED" || existing.status === "REFUNDED";
    if (terminal) {
      const payment = await tx.payment.findUniqueOrThrow({
        where: { id: existing.id },
        select: paymentFields,
      });
      const booking = await loadBooking(tx, existing.bookingId);
      return { duplicate: true, payment, booking, beforeStatus: existing.status };
    }

    const beforeStatus = existing.status;
    const before = auditPayment(existing);
    const now = new Date();
    const callbackPhone = input.payerPhone
      ? (normalizeKenyanPhone(input.payerPhone) ?? input.payerPhone)
      : null;

    if (input.resultCode === 0) {
      const receipt = input.receiptNumber?.trim();
      if (!receipt) {
        throw badRequest("A successful M-Pesa callback must include MpesaReceiptNumber");
      }

      if (input.callbackAmount !== undefined && input.callbackAmount !== null) {
        const callbackAmount = new Prisma.Decimal(input.callbackAmount.toFixed(2));
        if (!callbackAmount.equals(existing.amount)) {
          throw badRequest("The M-Pesa callback amount does not match the payment amount", {
            expected: money(existing.amount),
            received: money(callbackAmount),
          });
        }
      }

      assertCanAcceptPayment(existing.booking, existing.amount);

      await tx.payment.update({
        where: { id: existing.id },
        data: {
          status: "PAID",
          providerRef: receipt,
          paidAt: input.transactionDate ?? now,
          payerPhone: callbackPhone ?? existing.payerPhone,
          resultCode: input.resultCode,
          resultDesc: input.resultDesc,
          mpesaReceiptNumber: receipt,
          rawCallback: input.rawCallback,
          callbackReceivedAt: now,
        },
      });
    } else {
      await tx.payment.update({
        where: { id: existing.id },
        data: {
          status: "FAILED",
          payerPhone: callbackPhone ?? existing.payerPhone,
          resultCode: input.resultCode,
          resultDesc: input.resultDesc,
          rawCallback: input.rawCallback,
          callbackReceivedAt: now,
        },
      });
    }

    const paidAmount = await recomputePaidAmount(tx, existing.bookingId);
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: existing.id },
      select: paymentFields,
    });

    return {
      duplicate: false,
      payment,
      booking: { ...existing.booking, paidAmount },
      beforeStatus,
      before,
    };
  });

  if (!result.duplicate) {
    await recordAudit(
      {
        actorType: "SYSTEM",
        action: "payment.mpesa.callback",
        entityType: "Payment",
        entityId: result.payment.id,
        metadata: {
          bookingId: result.payment.bookingId,
          checkoutRequestId: input.checkoutRequestId,
          merchantRequestId: input.merchantRequestId,
          resultCode: input.resultCode,
          resultDesc: input.resultDesc,
          before: { status: result.beforeStatus },
          after: auditPayment(result.payment),
        },
      },
      auditContext,
    );
  }

  return {
    duplicate: result.duplicate,
    payment: toPayment(result.payment),
    booking: paymentSummary(result.booking),
  };
}

/** Reads the attempt the simulation endpoint is allowed to settle. */
export async function getMpesaAttempt(checkoutRequestId: string) {
  const payment = await db.payment.findUnique({
    where: { checkoutRequestId },
    select: {
      id: true,
      bookingId: true,
      amount: true,
      status: true,
      payerPhone: true,
      checkoutRequestId: true,
      merchantRequestId: true,
    },
  });

  if (!payment) {
    throw notFound(`No payment matches CheckoutRequestID "${checkoutRequestId}"`);
  }

  return payment;
}

/** Payment history plus a net running total and the derived status of the booking. */
export async function listPayments(bookingId: string, pagination: PaginationQuery) {
  const booking = await loadBooking(db, bookingId);

  const [rows, total, allRows] = await Promise.all([
    db.payment.findMany({
      where: { bookingId },
      select: paymentFields,
      orderBy: { createdAt: "asc" },
      ...paginationArgs(pagination),
    }),
    db.payment.count({ where: { bookingId } }),
    // Totals cover the whole history, not just the page the admin is looking at.
    db.payment.findMany({
      where: { bookingId },
      select: {
        status: true,
        amount: true,
        refunds: { select: { amount: true } },
      },
    }),
  ]);

  const paidTotal = allRows.reduce((sum, row) => {
    if (row.status !== "PAID" && row.status !== "REFUNDED") {
      return sum;
    }
    return sum.plus(row.amount).minus(refundedAmount(row));
  }, new Prisma.Decimal(0));
  const refundedTotal = allRows.reduce(
    (sum, row) => sum.plus(refundedAmount(row)),
    new Prisma.Decimal(0),
  );

  return {
    data: rows.map(toPayment),
    meta: {
      ...paginationMeta(total, pagination),
      paidTotal: money(paidTotal.isNegative() ? new Prisma.Decimal(0) : paidTotal),
      refundedTotal: money(refundedTotal),
      booking: paymentSummary(booking),
    },
  };
}

/**
 * Deleting a payment is allowed only while the booking is PENDING. A PAID row can be
 * removed there because the booking is not agreed yet; once it is confirmed or closed,
 * money is changed by recording a refund instead.
 */
export async function deletePayment(
  paymentId: string,
  adminId: string,
  auditContext: AuditContext = {},
) {
  const result = await db.$transaction(async (tx) => {
    const basic = await tx.payment.findUnique({
      where: { id: paymentId },
      select: { bookingId: true },
    });

    if (!basic) {
      throw notFound(`Payment "${paymentId}" was not found`);
    }

    await lockBooking(tx, basic.bookingId);

    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      select: {
        id: true,
        bookingId: true,
        amount: true,
        method: true,
        status: true,
        providerRef: true,
        paidAt: true,
        mpesaReceiptNumber: true,
        checkoutRequestId: true,
        booking: { select: bookingPaymentFields },
        refunds: { select: { id: true } },
      },
    });

    if (!payment) {
      throw notFound(`Payment "${paymentId}" was not found`);
    }

    if (payment.booking.status !== "PENDING") {
      throw conflict("Payments can only be deleted while the booking is pending", {
        bookingStatus: payment.booking.status,
      });
    }

    if (payment.refunds.length > 0) {
      throw conflict("A payment with refunds cannot be deleted", {
        refundCount: payment.refunds.length,
      });
    }

    await tx.payment.delete({ where: { id: paymentId } });
    const paidAmount = await recomputePaidAmount(tx, payment.bookingId);

    return {
      deletedPaymentId: paymentId,
      booking: { ...payment.booking, paidAmount },
      before: auditPayment(payment),
    };
  });

  await recordAudit(
    {
      actorType: "ADMIN",
      actorId: adminId,
      action: "payment.deleted",
      entityType: "Payment",
      entityId: result.deletedPaymentId,
      metadata: {
        bookingId: result.booking.id,
        before: result.before,
        after: null,
      },
    },
    auditContext,
  );

  return {
    deletedPaymentId: result.deletedPaymentId,
    booking: paymentSummary(result.booking),
  };
}

/** Marks a payment PAID or FAILED and sets the provider reference; recomputes the cache. */
export async function updatePayment(
  paymentId: string,
  input: UpdatePaymentInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  const result = await db.$transaction(async (tx) => {
    const basic = await tx.payment.findUnique({
      where: { id: paymentId },
      select: { bookingId: true },
    });

    if (!basic) {
      throw notFound(`Payment "${paymentId}" was not found`);
    }

    await lockBooking(tx, basic.bookingId);

    const existing = await tx.payment.findUnique({
      where: { id: paymentId },
      select: {
        id: true,
        bookingId: true,
        amount: true,
        method: true,
        status: true,
        providerRef: true,
        paidAt: true,
        mpesaReceiptNumber: true,
        checkoutRequestId: true,
        booking: { select: bookingPaymentFields },
        refunds: { select: { amount: true } },
      },
    });

    if (!existing) {
      throw notFound(`Payment "${paymentId}" was not found`);
    }

    if (
      input.status === undefined &&
      input.providerRef === undefined &&
      input.paidAt === undefined
    ) {
      throw badRequest("Provide status, providerRef or paidAt");
    }

    if (existing.status === "REFUNDED") {
      throw conflict("A fully refunded payment cannot be changed", {
        paymentStatus: existing.status,
      });
    }

    const refunded = refundedAmount(existing);
    if (input.status === "FAILED" && refunded.gt(0)) {
      throw conflict("A payment with refunds cannot be marked failed", {
        refundedAmount: money(refunded),
      });
    }

    const markingPaid = input.status === "PAID" && existing.status !== "PAID";
    if (markingPaid && ["CANCELLED", "REJECTED", "EXPIRED"].includes(existing.booking.status)) {
      throw conflict("A closed booking cannot accept a payment", {
        bookingStatus: existing.booking.status,
      });
    }
    if (markingPaid) {
      assertCanAcceptPayment(existing.booking, existing.amount);
    }

    const paidAt =
      input.paidAt !== undefined
        ? input.paidAt === null
          ? null
          : new Date(input.paidAt)
        : markingPaid && existing.paidAt === null
          ? new Date()
          : undefined;

    const payment = await tx.payment.update({
      where: { id: paymentId },
      data: {
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.providerRef !== undefined ? { providerRef: input.providerRef } : {}),
        ...(paidAt !== undefined ? { paidAt } : {}),
      },
      select: paymentFields,
    });

    const paidAmount = await recomputePaidAmount(tx, existing.bookingId);

    return {
      payment,
      booking: { ...existing.booking, paidAmount },
      before: auditPayment(existing),
    };
  });

  await recordAudit(
    {
      actorType: "ADMIN",
      actorId: adminId,
      action: "payment.updated",
      entityType: "Payment",
      entityId: result.payment.id,
      metadata: {
        bookingId: result.payment.bookingId,
        before: result.before,
        after: auditPayment(result.payment),
      },
    },
    auditContext,
  );

  return {
    payment: toPayment(result.payment),
    booking: paymentSummary(result.booking),
  };
}

/** Records money returned to the customer against one paid payment. */
export async function refundPayment(
  paymentId: string,
  input: RefundPaymentInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  const result = await db.$transaction(async (tx) => insertRefund(tx, paymentId, input, adminId), {
    isolationLevel: "Serializable",
    timeout: 10_000,
  });

  await recordAudit(
    {
      actorType: "ADMIN",
      actorId: adminId,
      action: "payment.refunded",
      entityType: "Payment",
      entityId: paymentId,
      metadata: {
        bookingId: result.payment.bookingId,
        refundId: result.refund.id,
        amount: money(result.refund.amount),
        reason: result.refund.reason,
        reference: result.refund.reference,
        refundedAt: result.refund.refundedAt.toISOString(),
        refundedById: result.refund.refundedById,
        paymentStatus: result.payment.status,
      },
    },
    auditContext,
  );

  return {
    payment: toPayment(result.payment),
    booking: paymentSummary(result.booking),
  };
}
