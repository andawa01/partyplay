import type { Request, Response } from "express";
import {
  categorySlugParamsSchema,
  createCategorySchema,
  updateCategorySchema,
} from "../schemas/categories";
import { idParamsSchema } from "../schemas/common";
import { paginationQuerySchema } from "../lib/pagination";
import * as categories from "../services/categories";

export async function listCategories(req: Request, res: Response): Promise<void> {
  const query = paginationQuerySchema.parse(req.query);
  res.json(await categories.listCategories(query));
}

export async function getCategory(req: Request, res: Response): Promise<void> {
  const { slug } = categorySlugParamsSchema.parse(req.params);
  res.json({ data: await categories.getCategoryBySlug(slug) });
}

export async function createCategory(req: Request, res: Response): Promise<void> {
  const input = createCategorySchema.parse(req.body);
  res.status(201).json({ data: await categories.createCategory(input) });
}

export async function updateCategory(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = updateCategorySchema.parse(req.body);
  res.json({ data: await categories.updateCategoryById(id, input) });
}

export async function deleteCategory(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  await categories.deleteCategoryById(id);
  res.status(204).send();
}
