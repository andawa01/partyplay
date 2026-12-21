import { timingSafeEqual } from "node:crypto";

import type { Request, Response } from "express";

import { MPESA_CALLBACK_HEADER, mpesaCallbackSecret } from "../config/mpesa";
import { ApiError, unauthorized } from "../lib/api-error";
import { idParamsSchema, idempotencyKeySchema } from "../schemas/common";
import { mpesaCallbackSchema, mpesaSimulationSchema, mpesaStkPushSchema } from "../schemas/mpesa";
import { IDEMPOTENCY_HEADER } from "../services/idempotency";
import * as mpesa from "../services/mpesa";

function auditContext(req: Request) {
  return { ip: req.ip, userAgent: req.get("user-agent") };
}

function requestSecret(req: Request): string | undefined {
  const header = req.get(MPESA_CALLBACK_HEADER);
  if (header) {
    return header;
  }
  return typeof req.query.token === "string" ? req.query.token : undefined;
}

function secretsMatch(expected: string, supplied: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  return (
    expectedBuffer.length === suppliedBuffer.length &&
    timingSafeEqual(expectedBuffer, suppliedBuffer)
  );
}

export async function stkPush(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = mpesaStkPushSchema.parse(req.body);
  const adminId = req.admin?.id;
  if (!adminId) {
    throw unauthorized("Authentication required");
  }

  const rawKey = req.get(IDEMPOTENCY_HEADER);
  const idempotencyKey = rawKey === undefined ? undefined : idempotencyKeySchema.parse(rawKey);
  const result = await mpesa.initiateStkPush(
    id,
    input,
    adminId,
    auditContext(req),
    idempotencyKey === undefined ? undefined : { key: idempotencyKey },
  );

  res.status(result.statusCode).json(result.body);
}

export async function simulateCallback(req: Request, res: Response): Promise<void> {
  const input = mpesaSimulationSchema.parse(req.body);
  res.json({ data: await mpesa.simulateMpesaCallback(input, auditContext(req)) });
}

export async function callback(req: Request, res: Response): Promise<void> {
  const expected = mpesaCallbackSecret();
  if (!expected) {
    throw new ApiError(
      503,
      "MPESA_CALLBACK_NOT_CONFIGURED",
      "MPESA_CALLBACK_SECRET must be configured before callbacks are accepted.",
    );
  }

  const supplied = requestSecret(req);
  if (!supplied || !secretsMatch(expected, supplied)) {
    throw new ApiError(
      401,
      "MPESA_CALLBACK_UNAUTHORIZED",
      "The M-Pesa callback token is missing or invalid.",
    );
  }

  const envelope = mpesaCallbackSchema.parse(req.body);
  await mpesa.handleMpesaCallback(envelope, auditContext(req));

  // Daraja only needs an acknowledgement. The stored payment is the source of truth.
  res.json({ ResultCode: 0, ResultDesc: "Callback processed" });
}
