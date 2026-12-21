import { z } from "zod";

import { phoneSchema } from "./common";
import { moneyAmountSchema } from "./payments";

export const mpesaStkPushSchema = z.object({
  amount: moneyAmountSchema,
  phone: phoneSchema,
});

export const mpesaSimulationSchema = z.object({
  checkoutRequestId: z.string().trim().min(1).max(128),
  outcome: z.enum(["SUCCESS", "FAILED"]),
});

const callbackItemSchema = z.object({
  Name: z.string().trim().min(1).max(64),
  Value: z.union([z.string(), z.number()]),
});

const stkCallbackSchema = z.object({
  MerchantRequestID: z.string().trim().min(1).max(128),
  CheckoutRequestID: z.string().trim().min(1).max(128),
  ResultCode: z.coerce.number().int(),
  ResultDesc: z.string().trim().min(1).max(500),
  CallbackMetadata: z
    .object({
      Item: z.array(callbackItemSchema).max(20),
    })
    .optional(),
});

export const mpesaCallbackSchema = z.object({
  Body: z.object({
    stkCallback: stkCallbackSchema,
  }),
});

export type MpesaStkPushInput = z.infer<typeof mpesaStkPushSchema>;
export type MpesaSimulationInput = z.infer<typeof mpesaSimulationSchema>;
export type MpesaCallbackEnvelope = z.infer<typeof mpesaCallbackSchema>;
