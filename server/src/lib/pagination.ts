import { z } from "zod";

/**
 * Every list that can grow uses the same contract: `page` and `pageSize` query
 * parameters plus a `meta` block with `total`, `page`, `pageSize` and `totalPages`.
 * The cap keeps a client from asking for the whole table in one request.
 */
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 100;

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export function paginationArgs({ page, pageSize }: PaginationQuery) {
  return { skip: (page - 1) * pageSize, take: pageSize };
}

export function paginationMeta(
  total: number,
  { page, pageSize }: PaginationQuery,
): { total: number; page: number; pageSize: number; totalPages: number } {
  return { total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
}
