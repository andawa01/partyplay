import { randomBytes } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { assertMpesaSimulationEnabled } from "../config/mpesa";
import { badRequest } from "../lib/api-error";
import { normalizeKenyanPhone } from "../lib/phone";
import type {
  MpesaCallbackEnvelope,
  MpesaSimulationInput,
  MpesaStkPushInput,
} from "../schemas/mpesa";
import type { AuditContext } from "./audit";
import {
  applyMpesaCallback,
  createMpesaPaymentAttempt,
  getMpesaAttempt,
  type MpesaCallbackResult,
} from "./payments";
import { claimIdempotency, hashRequest, releaseIdempotency } from "./idempotency";

/**
 * Daraja-shaped provider boundary. A real adapter must keep the same request/response and
 * callback shapes, then replace only this module; payment and booking rules stay here and
 * in services/payments.ts.
 */

export type MpesaStkPushResponse = {
  MerchantRequestID: string;
  CheckoutRequestID: string;
  ResponseCode: string;
  ResponseDescription: string;
  CustomerMessage: string;
};

export type MpesaStkPushResult = {
  statusCode: number;
  body: { data: MpesaStkPushResponse };
  replayed: boolean;
};

function providerId(prefix: string): string {
  return `${prefix}${Date.now()}${randomBytes(6).toString("hex")}`;
}

function darajaPhone(localPhone: string | null): string | null {
  if (!localPhone) {
    return null;
  }
  const normalized = normalizeKenyanPhone(localPhone);
  return normalized ? `254${normalized.slice(1)}` : null;
}

function callbackValue(
  items: Array<{ Name: string; Value: string | number }>,
  name: string,
): string | number | undefined {
  return items.find((item) => item.Name === name)?.Value;
}

/**
 * Daraja's TransactionDate is `yyyyMMddHHmmss` in East Africa Time. Convert it explicitly
 * instead of letting the server timezone decide what the customer's payment date means.
 */
function parseDarajaTimestamp(value: string | number | undefined): Date | null {
  if (value === undefined) {
    return null;
  }
  const digits = String(value).trim();
  if (!/^\d{14}$/.test(digits)) {
    return null;
  }

  const year = Number(digits.slice(0, 4));
  const month = Number(digits.slice(4, 6));
  const day = Number(digits.slice(6, 8));
  const hour = Number(digits.slice(8, 10));
  const minute = Number(digits.slice(10, 12));
  const second = Number(digits.slice(12, 14));
  const date = new Date(Date.UTC(year, month - 1, day, hour - 3, minute, second));
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDarajaTimestamp(date: Date): string {
  const eastAfrica = new Date(date.getTime() + 3 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    eastAfrica.getUTCFullYear(),
    pad(eastAfrica.getUTCMonth() + 1),
    pad(eastAfrica.getUTCDate()),
    pad(eastAfrica.getUTCHours()),
    pad(eastAfrica.getUTCMinutes()),
    pad(eastAfrica.getUTCSeconds()),
  ].join("");
}

export async function initiateStkPush(
  bookingId: string,
  input: MpesaStkPushInput,
  adminId: string,
  auditContext: AuditContext = {},
  idempotency?: { key: string },
): Promise<MpesaStkPushResult> {
  assertMpesaSimulationEnabled();

  const claim = idempotency
    ? await claimIdempotency({
        key: idempotency.key,
        scope: `payment.mpesa.stkpush:${bookingId}`,
        requestHash: hashRequest(input),
        actorType: "ADMIN",
        actorId: adminId,
      })
    : null;

  if (claim?.kind === "replay") {
    return {
      statusCode: claim.statusCode,
      body: claim.body as MpesaStkPushResult["body"],
      replayed: true,
    };
  }

  const merchantRequestId = providerId("MERCHANT-");
  const checkoutRequestId = `ws_CO_${Date.now()}_${randomBytes(6).toString("hex")}`;
  const response: MpesaStkPushResponse = {
    MerchantRequestID: merchantRequestId,
    CheckoutRequestID: checkoutRequestId,
    ResponseCode: "0",
    ResponseDescription: "Success. Request accepted for processing",
    CustomerMessage: "Success. Request accepted for processing",
  };

  try {
    await createMpesaPaymentAttempt(
      bookingId,
      {
        amount: input.amount,
        payerPhone: input.phone,
        merchantRequestId,
        checkoutRequestId,
      },
      adminId,
      auditContext,
      claim?.kind === "claimed"
        ? {
            claimId: claim.id,
            responseStatus: 200,
            responseBody: { data: response },
          }
        : undefined,
    );

    return {
      statusCode: 200,
      body: { data: response },
      replayed: false,
    };
  } catch (error) {
    if (claim?.kind === "claimed") {
      await releaseIdempotency(claim.id);
    }
    throw error;
  }
}

export async function handleMpesaCallback(
  envelope: MpesaCallbackEnvelope,
  auditContext: AuditContext = {},
): Promise<MpesaCallbackResult> {
  const stk = envelope.Body.stkCallback;
  const items = stk.CallbackMetadata?.Item ?? [];
  const amountValue = callbackValue(items, "Amount");
  const callbackAmount = amountValue === undefined ? null : Number(amountValue);

  if (callbackAmount !== null && !Number.isFinite(callbackAmount)) {
    throw badRequest("The M-Pesa callback Amount is not a number");
  }

  const phoneValue = callbackValue(items, "PhoneNumber");
  const receiptValue = callbackValue(items, "MpesaReceiptNumber");

  return applyMpesaCallback(
    {
      checkoutRequestId: stk.CheckoutRequestID,
      merchantRequestId: stk.MerchantRequestID,
      resultCode: stk.ResultCode,
      resultDesc: stk.ResultDesc,
      receiptNumber: receiptValue === undefined ? null : String(receiptValue),
      callbackAmount,
      payerPhone: phoneValue === undefined ? null : String(phoneValue),
      transactionDate: parseDarajaTimestamp(callbackValue(items, "TransactionDate")),
      rawCallback: envelope as unknown as Prisma.InputJsonValue,
    },
    auditContext,
  );
}

export type MpesaSimulationResult = MpesaCallbackResult;

/**
 * Builds the same callback envelope Daraja sends and feeds it through the real handler.
 * This is the only simulation step; removing this endpoint and registering the public
 * callback with Safaricom is the production swap.
 */
export async function simulateMpesaCallback(
  input: MpesaSimulationInput,
  auditContext: AuditContext = {},
): Promise<MpesaSimulationResult> {
  assertMpesaSimulationEnabled();

  const payment = await getMpesaAttempt(input.checkoutRequestId);
  const success = input.outcome === "SUCCESS";
  const transactionDate = formatDarajaTimestamp(new Date());
  const phone = darajaPhone(payment.payerPhone);

  const items: Array<{ Name: string; Value: string | number }> = [
    { Name: "Amount", Value: Number(payment.amount) },
  ];

  if (success) {
    items.push(
      {
        Name: "MpesaReceiptNumber",
        Value: `SIM${payment.id
          .replace(/[^a-z0-9]/gi, "")
          .slice(-12)
          .toUpperCase()}`,
      },
      { Name: "TransactionDate", Value: Number(transactionDate) },
    );
    if (phone) {
      items.push({ Name: "PhoneNumber", Value: Number(phone) });
    }
  }

  const envelope: MpesaCallbackEnvelope = {
    Body: {
      stkCallback: {
        MerchantRequestID: payment.merchantRequestId ?? "unknown",
        CheckoutRequestID: input.checkoutRequestId,
        ResultCode: success ? 0 : 1032,
        ResultDesc: success
          ? "The service request is processed successfully."
          : "Request cancelled by user",
        ...(success ? { CallbackMetadata: { Item: items } } : {}),
      },
    },
  };

  return handleMpesaCallback(envelope, auditContext);
}
