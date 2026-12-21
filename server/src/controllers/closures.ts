import type { Request, Response } from "express";

import { unauthorized } from "../lib/api-error";
import { auditContextFromRequest } from "../lib/request-context";
import { createClosureSchema } from "../schemas/closures";
import { idParamsSchema } from "../schemas/common";
import * as closures from "../services/closures";

function adminId(req: Request): string {
  const id = req.admin?.id;
  if (!id) {
    throw unauthorized("Authentication required");
  }
  return id;
}

export async function listClosures(_req: Request, res: Response): Promise<void> {
  res.json({ data: await closures.listClosures() });
}

export async function createClosure(req: Request, res: Response): Promise<void> {
  const input = createClosureSchema.parse(req.body);
  res.status(201).json({
    data: await closures.createClosure(input, adminId(req), auditContextFromRequest(req)),
  });
}

export async function deleteClosure(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  await closures.deleteClosure(id, adminId(req), auditContextFromRequest(req));
  res.status(204).end();
}
