import type { Request, Response } from "express";

import { paginationQuerySchema } from "../lib/pagination";
import { adminIdFromRequest, auditContextFromRequest } from "../lib/request-context";
import { idParamsSchema, slugParamsSchema } from "../schemas/common";
import { createPackageSchema, packageItemsSchema, updatePackageSchema } from "../schemas/packages";
import * as packages from "../services/packages";

export async function listPackages(req: Request, res: Response): Promise<void> {
  const query = paginationQuerySchema.parse(req.query);
  res.json(await packages.listPackages(query));
}

export async function getPackage(req: Request, res: Response): Promise<void> {
  const { slug } = slugParamsSchema.parse(req.params);
  res.json({ data: await packages.getPackageBySlug(slug) });
}

export async function listAdminPackages(req: Request, res: Response): Promise<void> {
  const query = paginationQuerySchema.parse(req.query);
  res.json(await packages.listAdminPackages(query));
}

export async function getAdminPackage(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  res.json({ data: await packages.getAdminPackageById(id) });
}

export async function createPackage(req: Request, res: Response): Promise<void> {
  const input = createPackageSchema.parse(req.body);
  res.status(201).json({
    data: await packages.createPackage(
      input,
      adminIdFromRequest(req),
      auditContextFromRequest(req),
    ),
  });
}

export async function updatePackage(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = updatePackageSchema.parse(req.body);
  res.json({
    data: await packages.updatePackageById(
      id,
      input,
      adminIdFromRequest(req),
      auditContextFromRequest(req),
    ),
  });
}

export async function deletePackage(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  await packages.deletePackageById(id, adminIdFromRequest(req), auditContextFromRequest(req));
  res.status(204).send();
}

export async function replacePackageItems(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = packageItemsSchema.parse(req.body);
  res.json({
    data: await packages.replacePackageItems(
      id,
      input,
      adminIdFromRequest(req),
      auditContextFromRequest(req),
    ),
  });
}
