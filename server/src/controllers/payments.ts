import type { Request, Response } from "express";

import { unauthorized } from "../lib/api-error";
import { paginationQuerySchema } from "../lib/pagination";
import { idParamsSchema, idempotencyKeySchema } from "../schemas/common";
import { createPaymentSchema, refundPaymentSchema, updatePaymentSchema } from "../schemas/payments";
import { IDEMPOTENCY_HEADER } from "../services/idempotency";
import * as payments from "../services/payments";

function adminId(req: Request): string {
  const id = req.admin?.id;
  if (!id) {
    throw unauthorized("Authentication required");
  }
  return id;
}

function auditContext(req: Request) {
  return { ip: req.ip, userAgent: req.get("user-agent") };
}

export async function createPayment(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = createPaymentSchema.parse(req.body);
  const rawKey = req.get(IDEMPOTENCY_HEADER);
  const idempotencyKey = rawKey === undefined ? undefined : idempotencyKeySchema.parse(rawKey);
  const result = await payments.recordPayment(
    id,
    input,
    adminId(req),
    idempotencyKey === undefined ? undefined : { key: idempotencyKey },
    auditContext(req),
  );
  res.status(result.statusCode).json(result.body);
}

export async function listPayments(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const query = paginationQuerySchema.parse(req.query);
  res.json(await payments.listPayments(id, query));
}

export async function deletePayment(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  res.json({ data: await payments.deletePayment(id, adminId(req), auditContext(req)) });
}

export async function updatePayment(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = updatePaymentSchema.parse(req.body);
  res.json({ data: await payments.updatePayment(id, input, adminId(req), auditContext(req)) });
}

export async function refundPayment(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = refundPaymentSchema.parse(req.body);
  res
    .status(201)
    .json({ data: await payments.refundPayment(id, input, adminId(req), auditContext(req)) });
}
