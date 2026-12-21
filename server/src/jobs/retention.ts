import "dotenv/config";

import { db, ensureClient } from "../config/db";
import { runRetention } from "../services/retention";

/**
 * Scheduled retention job (P4-04). Run it from cron/systemd, or let the production
 * compose `retention` service call it every RETENTION_INTERVAL_HOURS.
 *
 * Dry run:  npm run job:retention:dry
 * Once:     npm run job:retention
 * Always:   npm run job:retention:watch
 */
const DEFAULT_INTERVAL_HOURS = 24;

let timer: NodeJS.Timeout | undefined;
let inFlight: Promise<void> | undefined;

function intervalHours(): number {
  const configured = Number(process.env.RETENTION_INTERVAL_HOURS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_INTERVAL_HOURS;
}

async function runOnce(dryRun: boolean): Promise<void> {
  const report = await runRetention({ dryRun });
  console.log(`[retention] ${JSON.stringify(report)}`);
}

async function scheduledRun(): Promise<void> {
  if (inFlight) {
    console.warn("[retention] previous run still in progress; skipping this pass");
    return;
  }

  inFlight = runOnce(false).catch((error) => {
    console.error("[retention] run failed", error);
  });
  try {
    await inFlight;
  } finally {
    inFlight = undefined;
  }
}

async function runForever(): Promise<void> {
  const hours = intervalHours();
  console.log(`[retention] running every ${hours} hour(s)`);

  await scheduledRun();
  timer = setInterval(
    () => {
      void scheduledRun();
    },
    hours * 60 * 60_000,
  );
}

async function stop(signal: NodeJS.Signals): Promise<void> {
  console.log(`[retention] ${signal} received, stopping`);
  if (timer) {
    clearInterval(timer);
  }
  await inFlight;
  await db.$disconnect();
  process.exit(0);
}

async function main(): Promise<void> {
  await ensureClient();

  if (process.argv.includes("--once") || process.argv.includes("--dry-run")) {
    await runOnce(process.argv.includes("--dry-run"));
    await db.$disconnect();
    return;
  }

  process.once("SIGTERM", () => void stop("SIGTERM"));
  process.once("SIGINT", () => void stop("SIGINT"));
  await runForever();
}

main().catch((error) => {
  console.error("[retention] fatal", error);
  process.exitCode = 1;
});
