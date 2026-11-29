import type { QueryClient } from "@tanstack/react-query";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../lib/api";
import type {
  BookingPaymentSummary,
  PaymentDeleteResult,
  PaymentEditFormValues,
  PaymentMutationResult,
  PaymentsMeta,
  MpesaSimulationOutcome,
  MpesaSimulationResult,
  MpesaStkPushResponse,
  PaymentRow,
  PaymentWriteInput,
  RefundWriteInput,
} from "../lib/admin-payments";
import { paymentEditPayload } from "../lib/admin-payments";
import type { AdminBookingDetail } from "../lib/admin-bookings";
import { queryKeys } from "../lib/query-keys";

function applyPaymentSummary(queryClient: QueryClient, summary: BookingPaymentSummary): void {
  queryClient.setQueryData<AdminBookingDetail>(queryKeys.admin.booking(summary.id), (current) =>
    current
      ? {
          ...current,
          paidAmount: summary.paidAmount,
          paymentStatus: summary.paymentStatus,
          totals: {
            ...current.totals,
            paidAmount: summary.paidAmount,
            amountDue: summary.amountDue,
            overpaidBy: summary.overpaidBy,
          },
        }
      : current,
  );
}

function refreshAfterPayment(queryClient: QueryClient, bookingId: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.payments(bookingId) }),
    queryClient.invalidateQueries({ queryKey: ["admin", "bookings"] }),
    queryClient.invalidateQueries({ queryKey: ["admin", "booking-counts"] }),
    queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] }),
  ]);
}

export function useBookingPayments(bookingId: string) {
  return useQuery({
    queryKey: queryKeys.admin.payments(bookingId),
    queryFn: async () => {
      const result = await apiFetch<PaymentRow[], PaymentsMeta>(
        `/api/admin/bookings/${bookingId}/payments`,
      );
      return {
        items: result.data,
        meta: result.meta,
      };
    },
    enabled: bookingId !== "",
    staleTime: 15_000,
  });
}

export function useRecordPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      bookingId,
      input,
      idempotencyKey,
    }: {
      bookingId: string;
      input: PaymentWriteInput;
      idempotencyKey: string;
    }) =>
      (
        await apiFetch<PaymentMutationResult>(`/api/admin/bookings/${bookingId}/payments`, {
          method: "POST",
          headers: { "Idempotency-Key": idempotencyKey },
          body: JSON.stringify(input),
        })
      ).data,
    onSuccess: (result) => {
      applyPaymentSummary(queryClient, result.booking);
      return refreshAfterPayment(queryClient, result.booking.id);
    },
  });
}

export function useMpesaStkPush() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      bookingId,
      amount,
      phone,
      idempotencyKey,
    }: {
      bookingId: string;
      amount: number;
      phone: string;
      idempotencyKey: string;
    }) =>
      (
        await apiFetch<MpesaStkPushResponse>(
          `/api/admin/bookings/${bookingId}/payments/mpesa/stkpush`,
          {
            method: "POST",
            headers: { "Idempotency-Key": idempotencyKey },
            body: JSON.stringify({ amount, phone }),
          },
        )
      ).data,
    onSuccess: (_result, variables) => refreshAfterPayment(queryClient, variables.bookingId),
  });
}

export function useSimulateMpesaCallback() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      checkoutRequestId,
      outcome,
    }: {
      checkoutRequestId: string;
      outcome: MpesaSimulationOutcome;
    }) =>
      (
        await apiFetch<MpesaSimulationResult>("/api/admin/payments/mpesa/simulate", {
          method: "POST",
          body: JSON.stringify({ checkoutRequestId, outcome }),
        })
      ).data,
    onSuccess: (result) => {
      applyPaymentSummary(queryClient, result.booking);
      return refreshAfterPayment(queryClient, result.booking.id);
    },
  });
}

export function useUpdatePayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ paymentId, input }: { paymentId: string; input: PaymentEditFormValues }) =>
      (
        await apiFetch<PaymentMutationResult>(`/api/admin/payments/${paymentId}`, {
          method: "PATCH",
          body: JSON.stringify(paymentEditPayload(input)),
        })
      ).data,
    onSuccess: (result) => {
      applyPaymentSummary(queryClient, result.booking);
      return refreshAfterPayment(queryClient, result.booking.id);
    },
  });
}

export function useRefundPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ paymentId, input }: { paymentId: string; input: RefundWriteInput }) =>
      (
        await apiFetch<PaymentMutationResult>(`/api/admin/payments/${paymentId}/refunds`, {
          method: "POST",
          body: JSON.stringify(input),
        })
      ).data,
    onSuccess: (result) => {
      applyPaymentSummary(queryClient, result.booking);
      return refreshAfterPayment(queryClient, result.booking.id);
    },
  });
}

export function useDeletePayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ paymentId }: { paymentId: string }) =>
      (
        await apiFetch<PaymentDeleteResult>(`/api/admin/payments/${paymentId}`, {
          method: "DELETE",
        })
      ).data,
    onSuccess: (result) => {
      applyPaymentSummary(queryClient, result.booking);
      return refreshAfterPayment(queryClient, result.booking.id);
    },
  });
}
