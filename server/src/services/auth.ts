import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { Prisma, Role } from "@prisma/client";
import bcrypt from "bcrypt";

import { db } from "../config/db";
import { ApiError, badRequest, forbidden, unauthorized } from "../lib/api-error";
import { isEmailConfigured, sendPasswordResetEmail } from "../lib/email";
import { passwordResetUrl } from "../lib/password-reset";
import { signSessionToken } from "../lib/tokens";
import type { ChangePasswordInput, LoginInput, ResetPasswordInput } from "../schemas/auth";

export const PASSWORD_COST = 12;
export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
export const PASSWORD_RESET_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface AdminSummary {
  id: string;
  email: string;
  name: string | null;
  role: Role;
}

export interface AdminSession extends AdminSummary {
  sessionVersion: number;
  isActive: boolean;
}

const adminSummaryFields = {
  id: true,
  email: true,
  name: true,
  role: true,
} satisfies Prisma.AdminSelect;

/**
 * Compared against when the email is unknown, so a failed login costs the same bcrypt
 * work either way and response time does not reveal which emails exist. Built lazily
 * because generating it costs one hash at startup and is never needed otherwise.
 */
let dummyHash: Promise<string> | undefined;

function getDummyHash(): Promise<string> {
  dummyHash ??= bcrypt.hash(randomUUID(), PASSWORD_COST);
  return dummyHash;
}

export async function login(input: LoginInput): Promise<{ admin: AdminSummary; token: string }> {
  const admin = await db.admin.findUnique({
    where: { email: input.email },
    select: { ...adminSummaryFields, password: true, sessionVersion: true, isActive: true },
  });

  if (!admin) {
    await bcrypt.compare(input.password, await getDummyHash());
    throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const passwordMatches = await bcrypt.compare(input.password, admin.password);
  if (!passwordMatches) {
    throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  if (!admin.isActive) {
    throw forbidden("This account has been disabled. Ask the owner to re-enable it.");
  }

  const { password: _password, sessionVersion, isActive: _isActive, ...summary } = admin;
  return {
    admin: summary,
    token: signSessionToken(admin.id, sessionVersion),
  };
}

/** Resolves the admin behind a session token; null means the row is gone. */
export async function findAdminForSession(adminId: string): Promise<AdminSession | null> {
  return db.admin.findUnique({
    where: { id: adminId },
    select: { ...adminSummaryFields, sessionVersion: true, isActive: true },
  });
}

export async function changePassword(adminId: string, input: ChangePasswordInput): Promise<void> {
  const admin = await db.admin.findUnique({
    where: { id: adminId },
    select: { password: true },
  });

  if (!admin) {
    throw unauthorized("Your session is no longer valid. Sign in again.");
  }

  const currentMatches = await bcrypt.compare(input.currentPassword, admin.password);
  if (!currentMatches) {
    throw badRequest("Current password is incorrect");
  }

  const password = await bcrypt.hash(input.newPassword, PASSWORD_COST);
  await db.admin.update({ where: { id: adminId }, data: { password } });
}

function hashResetToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Removes used or expired reset rows after a short retention window. Cleanup-on-issue
 * keeps the table bounded without adding a scheduler or delaying the reset request.
 */
export async function cleanupPasswordResetTokens(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - PASSWORD_RESET_RETENTION_MS);
  const result = await db.passwordResetToken.deleteMany({
    where: {
      OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }],
    },
  });
  return result.count;
}

/**
 * Creates a one-time reset link token. Only the hash is stored, and issuing a new token
 * cancels any previous unused link for the same admin.
 */
export async function issuePasswordResetToken(
  adminId: string,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);

  try {
    await cleanupPasswordResetTokens(now);
  } catch (error) {
    // Cleanup is housekeeping; never block a reset link because it failed.
    console.error("Could not clean up password reset tokens", error);
  }

  await db.$transaction([
    db.passwordResetToken.updateMany({
      where: { adminId, usedAt: null },
      data: { usedAt: now },
    }),
    db.passwordResetToken.create({
      data: { adminId, tokenHash: hashResetToken(token), expiresAt },
    }),
  ]);

  return { token, expiresAt };
}

/**
 * Sends a reset link when the email belongs to an admin. The caller returns the same
 * response either way, so this endpoint cannot be used to enumerate accounts.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  if (!isEmailConfigured()) {
    throw new ApiError(503, "EMAIL_NOT_CONFIGURED", "Password reset email is not configured yet.");
  }

  const admin = await db.admin.findUnique({
    where: { email },
    select: { id: true, email: true, name: true },
  });
  if (!admin) {
    return;
  }

  const { token, expiresAt } = await issuePasswordResetToken(admin.id);
  try {
    await sendPasswordResetEmail({
      to: admin.email,
      name: admin.name,
      resetUrl: passwordResetUrl(token),
      expiresAt,
    });
  } catch (error) {
    // Keep the public response generic. The operator can inspect the server log and
    // retry; the unused token is superseded by the next request.
    console.error("Could not send password reset email", error);
  }
}

/**
 * Consumes a reset token and changes the password in one transaction. The conditional
 * `updateMany` means two concurrent submissions cannot both reset the account.
 */
export async function resetPassword(input: ResetPasswordInput): Promise<void> {
  const now = new Date();
  const record = await db.passwordResetToken.findUnique({
    where: { tokenHash: hashResetToken(input.token) },
    select: {
      id: true,
      adminId: true,
      expiresAt: true,
      usedAt: true,
      admin: { select: { password: true } },
    },
  });

  if (!record || record.usedAt || record.expiresAt <= now) {
    throw badRequest("This reset link is invalid or has expired. Request a new one.");
  }

  // A reset must not leave the account on the same password it already had.
  if (await bcrypt.compare(input.newPassword, record.admin.password)) {
    throw badRequest("Choose a password different from your current one");
  }

  // Hash before opening the transaction so bcrypt does not hold a database lock.
  const password = await bcrypt.hash(input.newPassword, PASSWORD_COST);

  await db.$transaction(async (tx) => {
    const consumedAt = new Date();
    const consumed = await tx.passwordResetToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: consumedAt } },
      data: { usedAt: consumedAt },
    });
    if (consumed.count !== 1) {
      throw badRequest("This reset link is invalid or has expired. Request a new one.");
    }

    // Any other outstanding link for this admin is now useless too.
    await tx.passwordResetToken.updateMany({
      where: { adminId: record.adminId, usedAt: null },
      data: { usedAt: consumedAt },
    });

    await tx.admin.update({
      where: { id: record.adminId },
      data: { password, sessionVersion: { increment: 1 } },
    });
  });
}
