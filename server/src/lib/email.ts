import { Resend } from "resend";

import { escapeHtml } from "./html";

interface PasswordResetEmail {
  to: string;
  name?: string | null;
  resetUrl: string;
  expiresAt: Date;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

type EmailProvider = "brevo" | "resend";

/**
 * Brevo wins when its key is set. That matters because Resend in test mode only
 * delivers to the account owner's address, while Brevo can send to anyone once the
 * sender address is verified.
 */
function activeProvider(): EmailProvider | null {
  if (process.env.BREVO_API_KEY?.trim()) return "brevo";
  if (process.env.RESEND_API_KEY?.trim()) return "resend";
  return null;
}

const UNSAFE_MAIL_FROM_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "live.com",
  "hotmail.com",
]);

export function isEmailConfigured(): boolean {
  const provider = activeProvider();
  const from = process.env.MAIL_FROM?.trim();
  if (!provider || !from) return false;
  const domain = from.split("@")[1];
  if (!domain) return false;
  if (UNSAFE_MAIL_FROM_DOMAINS.has(domain)) return false;
  return true;
}

/** MAIL_FROM is either `name@example.com` or `Name <name@example.com>`. */
function parseFrom(raw: string): { email: string; name?: string } {
  const match = raw.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (match) return { email: match[2].trim(), name: match[1] || undefined };
  return { email: raw.trim() };
}

/** Brevo's transaction API. A 201 is success; anything else is an error with a message. */
async function sendWithBrevo(message: EmailMessage): Promise<void> {
  const sender = parseFrom(process.env.MAIL_FROM!.trim());
  const name = process.env.MAIL_FROM_NAME?.trim() || sender.name;

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": process.env.BREVO_API_KEY!.trim(),
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      sender: { email: sender.email, ...(name ? { name } : {}) },
      to: [{ email: message.to }],
      subject: message.subject,
      htmlContent: message.html,
      textContent: message.text,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    let reason = body;
    try {
      reason = (JSON.parse(body) as { message?: string }).message ?? body;
    } catch {
      // Keep the raw body when Brevo answers with something other than JSON.
    }
    throw new Error(`Brevo rejected the email (${response.status}): ${reason || "no detail"}`);
  }
}

async function sendWithResend(message: EmailMessage): Promise<void> {
  const resend = new Resend(process.env.RESEND_API_KEY!.trim());
  const { error } = await resend.emails.send({
    from: process.env.MAIL_FROM!.trim(),
    ...message,
  });

  if (error) {
    throw new Error(`Resend rejected the email: ${error.message}`);
  }
}

/** One transport for every message; the caller decides whether the failure is fatal. */
export async function sendEmail(message: EmailMessage): Promise<void> {
  const provider = activeProvider();
  if (!provider || !process.env.MAIL_FROM?.trim()) {
    throw new Error("Set BREVO_API_KEY (or RESEND_API_KEY) and MAIL_FROM to send email.");
  }

  if (provider === "brevo") {
    await sendWithBrevo(message);
    return;
  }
  await sendWithResend(message);
}

/** Sends through the configured provider; callers deliberately do not expose send failures. */
export async function sendPasswordResetEmail({
  to,
  name,
  resetUrl,
  expiresAt,
}: PasswordResetEmail): Promise<void> {
  const greeting = name?.trim() ? `Hi ${name.trim()},` : "Hello,";
  const safeUrl = escapeHtml(resetUrl);
  const expires = expiresAt.toLocaleString("en-KE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Nairobi",
  });

  await sendEmail({
    to,
    subject: "Reset your Bounciellepartyevents admin password",
    text: [
      greeting,
      "",
      "A password reset was requested for your Bounciellepartyevents admin account.",
      "",
      `Choose a new password: ${resetUrl}`,
      "",
      `This one-time link expires at ${expires} (30 minutes) and cannot be used twice.`,
      "If you did not request this, ignore this email. Your password will not change.",
    ].join("\n"),
    html: `
      <div style="font-family:Arial,sans-serif;line-height:1.6;color:#0f172a;max-width:560px;margin:0 auto;padding:24px">
        <p style="font-size:20px;font-weight:700;color:#0369a1;margin:0 0 20px">Bounciellepartyevents Admin</p>
        <p>${escapeHtml(greeting)}</p>
        <p>A password reset was requested for your Bounciellepartyevents admin account.</p>
        <p style="margin:28px 0">
          <a href="${safeUrl}" style="display:inline-block;background:#0369a1;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">
            Choose a new password
          </a>
        </p>
        <p>This one-time link expires at <strong>${escapeHtml(expires)}</strong> (30 minutes) and cannot be used twice.</p>
        <p style="color:#475569;font-size:14px">If you did not request this, ignore this email. Your password will not change.</p>
      </div>
    `,
  });
}
