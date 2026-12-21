import type { Request, Response } from "express";

import { paginationQuerySchema } from "../lib/pagination";
import { adminIdFromRequest, auditContextFromRequest } from "../lib/request-context";
import { idParamsSchema } from "../schemas/common";
import { createOfferSchema, updateOfferSchema } from "../schemas/offers";
import * as offers from "../services/offers";

export async function listOffers(req: Request, res: Response): Promise<void> {
  const query = paginationQuerySchema.parse(req.query);
  res.json(await offers.listOffers(query));
}

export async function listAdminOffers(req: Request, res: Response): Promise<void> {
  const query = paginationQuerySchema.parse(req.query);
  res.json(await offers.listAdminOffers(query));
}

export async function createOffer(req: Request, res: Response): Promise<void> {
  const input = createOfferSchema.parse(req.body);
  res.status(201).json({
    data: await offers.createOffer(input, adminIdFromRequest(req), auditContextFromRequest(req)),
  });
}

export async function updateOffer(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = updateOfferSchema.parse(req.body);
  res.json({
    data: await offers.updateOfferById(
      id,
      input,
      adminIdFromRequest(req),
      auditContextFromRequest(req),
    ),
  });
}

export async function deleteOffer(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  await offers.deleteOfferById(id, adminIdFromRequest(req), auditContextFromRequest(req));
  res.status(204).send();
}
