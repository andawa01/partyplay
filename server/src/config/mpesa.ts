import { ApiError } from "../lib/api-error";

/** Daraja does not sign callbacks, so the provider is configured to append this secret. */
export const MPESA_CALLBACK_HEADER = "x-mpesa-callback-token";

/** Only used outside production when MPESA_CALLBACK_SECRET is unset. */
export const DEV_MPESA_CALLBACK_SECRET = "partyplay-dev-mpesa-callback";

export function mpesaCallbackSecret(): string | null {
  const configured = process.env.MPESA_CALLBACK_SECRET?.trim();
  if (configured) {
    return configured;
  }

  return process.env.NODE_ENV === "production" ? null : DEV_MPESA_CALLBACK_SECRET;
}

/**
 * This repository ships the Daraja-shaped simulation, not live Safaricom credentials.
 * Never allow the simulation endpoints to run in production; replacing the transport
 * module with a real adapter is the intended upgrade path.
 */
export function isMpesaSimulationEnabled(): boolean {
  if (process.env.NODE_ENV === "production") {
    return false;
  }
  return process.env.MPESA_SIMULATION_ENABLED?.trim().toLowerCase() !== "false";
}

export function assertMpesaSimulationEnabled(): void {
  if (!isMpesaSimulationEnabled()) {
    throw new ApiError(
      403,
      "MPESA_SIMULATION_DISABLED",
      "M-Pesa simulation is disabled. Configure a real Daraja provider before using this endpoint.",
    );
  }
}
