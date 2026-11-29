import { createHash } from "node:crypto";

import { Prisma } from "@prisma/client";

import { db } from "../config/db";
import { ApiError } from "../lib/api-error";

/**
 * A request is claimed before the business transaction starts. Another request with the
 * same key and scope waits for that claim to complete, then replays the stored response
 * instead of running the write again. Completion is written in the same transaction as
 * the booking/payment, so a committed booking always has a committed replay body.
 */
export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

const CLAIM_STALE_MS = 30_000;
const WAIT_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 50;
const CLAIM_ATTEMPTS = 3;

export type IdempotencyClaim =
  { kind: "claimed"; id: string } | { kind: "replay"; statusCode: number; body: unknown };

type ClaimInput = {
  key: string;
  scope: string;
  requestHash: string;
  actorType?: "ADMIN" | "CUSTOMER";
  actorId?: string | null;
};

type CompletedResponse = {
  statusCode: number;
  body: unknown;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** JSON with object keys sorted, so equivalent bodies always hash the same. */
export function stableStringify(value: unknown): string {
  if (value === undefined) {
    return "null";
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

export function hashRequest(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function isReplayable(row: {
  state: string;
  requestHash: string;
  statusCode: number | null;
  responseBody: Prisma.JsonValue | null;
}): row is {
  state: "COMPLETED";
  requestHash: string;
  statusCode: number;
  responseBody: Prisma.JsonValue;
} {
  return row.state === "COMPLETED" && row.statusCode !== null && row.responseBody !== null;
}

async function findClaim(key: string, scope: string) {
  return db.idempotencyKey.findUnique({
    where: { key_scope: { key, scope } },
  });
}

/**
 * Waits for an in-flight claim to become replayable. Returns null when the claim vanished
 * (the first attempt failed) so the caller can claim it itself.
 */
async function waitForCompletion(key: string, scope: string) {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;

  while (true) {
    const row = await findClaim(key, scope);

    if (!row) {
      return null;
    }

    if (isReplayable(row)) {
      return row;
    }

    const staleAt = row.updatedAt.getTime() + CLAIM_STALE_MS;
    if (row.expiresAt.getTime() <= Date.now() || staleAt <= Date.now()) {
      await db.idempotencyKey.deleteMany({
        where: { id: row.id, state: "IN_PROGRESS" },
      });
      return null;
    }

    if (Date.now() >= deadline) {
      return row;
    }

    await sleep(POLL_INTERVAL_MS);
  }
}

/**
 * Claims a key or returns the response from the request that already used it. A different
 * request body on the same key is a conflict, never a silent second write.
 */
export async function claimIdempotency(input: ClaimInput): Promise<IdempotencyClaim> {
  for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
    const existing = await findClaim(input.key, input.scope);

    if (existing) {
      // Expiry wins over body equality: an expired key is simply reusable, even with a
      // different request. A stuck IN_PROGRESS claim is treated the same way.
      const staleAt = existing.updatedAt.getTime() + CLAIM_STALE_MS;
      if (
        existing.expiresAt.getTime() <= Date.now() ||
        (existing.state === "IN_PROGRESS" && staleAt <= Date.now())
      ) {
        await db.idempotencyKey.deleteMany({
          where: { id: existing.id, state: "IN_PROGRESS" },
        });
        await db.idempotencyKey.deleteMany({
          where: { id: existing.id, state: "COMPLETED", expiresAt: { lte: new Date() } },
        });
        continue;
      }

      if (existing.requestHash !== input.requestHash) {
        throw new ApiError(
          409,
          "IDEMPOTENCY_KEY_REUSED",
          "This Idempotency-Key was already used with a different request",
        );
      }

      if (isReplayable(existing)) {
        return {
          kind: "replay",
          statusCode: existing.statusCode,
          body: existing.responseBody,
        };
      }

      const completed = await waitForCompletion(input.key, input.scope);
      if (completed) {
        if (completed.requestHash !== input.requestHash) {
          throw new ApiError(
            409,
            "IDEMPOTENCY_KEY_REUSED",
            "This Idempotency-Key was already used with a different request",
          );
        }

        if (isReplayable(completed)) {
          return {
            kind: "replay",
            statusCode: completed.statusCode,
            body: completed.responseBody,
          };
        }
      }

      if (completed) {
        throw new ApiError(
          409,
          "IDEMPOTENCY_IN_PROGRESS",
          "The original request is still being processed. Retry with the same key.",
        );
      }

      continue;
    }

    try {
      const created = await db.idempotencyKey.create({
        data: {
          key: input.key,
          scope: input.scope,
          requestHash: input.requestHash,
          actorType: input.actorType ?? null,
          actorId: input.actorId ?? null,
          state: "IN_PROGRESS",
          expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
        },
        select: { id: true },
      });

      return { kind: "claimed", id: created.id };
    } catch (error) {
      // Two first attempts can race between the lookup and the insert. The loser retries
      // the lookup and will see the winner's claim.
      if (isUniqueViolation(error)) {
        continue;
      }
      throw error;
    }
  }

  throw new ApiError(
    409,
    "IDEMPOTENCY_IN_PROGRESS",
    "The original request is still being processed. Retry with the same key.",
  );
}

/** Stores the exact response to replay. Must run inside the business transaction. */
export async function completeIdempotency(
  tx: Prisma.TransactionClient,
  claimId: string,
  response: CompletedResponse,
): Promise<void> {
  const result = await tx.idempotencyKey.updateMany({
    where: { id: claimId, state: "IN_PROGRESS" },
    data: {
      state: "COMPLETED",
      statusCode: response.statusCode,
      responseBody: response.body as Prisma.InputJsonValue,
      completedAt: new Date(),
      expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    },
  });

  // The claim was removed as stale while this transaction ran. Rolling back is the safe
  // outcome: another attempt may now own the key and must not see two writes.
  if (result.count === 0) {
    throw new ApiError(
      409,
      "IDEMPOTENCY_IN_PROGRESS",
      "The request could not be completed idempotently. Retry with the same key.",
    );
  }
}

/** A failed business transaction must free the key so the caller can retry cleanly. */
export async function releaseIdempotency(claimId: string): Promise<void> {
  try {
    await db.idempotencyKey.deleteMany({
      where: { id: claimId, state: "IN_PROGRESS" },
    });
  } catch (error) {
    console.error("Could not release idempotency claim", error);
  }
}
