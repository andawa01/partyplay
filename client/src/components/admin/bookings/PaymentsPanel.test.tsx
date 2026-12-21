import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminBookingDetail } from "../../../lib/admin-bookings";
import type { BookingPaymentSummary, PaymentRefund, PaymentRow } from "../../../lib/admin-payments";
import { SITE_FALLBACK } from "../../../lib/site";
import { PaymentsPanel } from "./PaymentsPanel";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderWithClient(children: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });
  queryClient.setQueryData(["site"], SITE_FALLBACK);
  return render(<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>);
}

const booking: AdminBookingDetail = {
  id: "booking-1",
  code: "PP-TEST01",
  status: "PENDING",
  customer: {
    id: "customer-1",
    name: "Test Customer",
    phone: "0711000001",
    email: "test@example.test",
  },
  startDate: "2026-12-10",
  endDate: "2026-12-12",
  rentalDays: 3,
  fulfilmentMethod: "COLLECTION",
  totalAmount: "1200.00",
  paidAmount: "0.00",
  paymentStatus: "UNPAID",
  currency: "KES",
  holdExpiresAt: null,
  holdExpired: false,
  createdAt: "2026-11-22T10:00:00.000Z",
  createdBy: null,
  items: [],
  packages: [],
  stockHolds: [],
  payments: [],
  statusHistory: [],
  edits: [],
  totals: {
    subtotal: "1200.00",
    discountAmount: "0.00",
    transportCharge: "0.00",
    totalAmount: "1200.00",
    paidAmount: "0.00",
    amountDue: "1200.00",
    overpaidBy: "0.00",
  },
  notes: null,
  specialRequests: null,
  dropoffAddress: null,
  dropoffNotes: null,
  pickupAddress: "Test collection point",
  pickupNotes: null,
  approvedAt: null,
  cancelledAt: null,
  fulfilmentDate: null,
  updatedAt: "2026-11-22T10:00:00.000Z",
};

const summary: BookingPaymentSummary = {
  id: booking.id,
  code: booking.code,
  status: booking.status,
  totalAmount: "1200.00",
  paidAmount: "500.00",
  amountDue: "700.00",
  overpaidBy: "0.00",
  paymentStatus: "PARTIALLY_PAID",
};

const payment: PaymentRow = {
  id: "payment-1",
  bookingId: booking.id,
  amount: "500.00",
  method: "MPESA",
  status: "PAID",
  providerRef: "QJ72X8ABC",
  description: "Deposit",
  paidAt: "2026-11-22T09:00:00.000Z",
  createdAt: "2026-11-22T09:00:00.000Z",
  updatedAt: "2026-11-22T09:00:00.000Z",
  paidBy: { id: "admin-1", name: "Owner", email: "owner@partyplay.co.ke" },
  refundedAmount: "0.00",
  refundableAmount: "500.00",
  refunds: [],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PaymentsPanel", () => {
  it("uses the server's paid total and balance instead of recalculating", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(200, {
          data: [payment],
          meta: { total: 1, paidTotal: "500.00", booking: summary },
        }),
      ),
    );

    renderWithClient(<PaymentsPanel booking={booking} />);

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("QJ72X8ABC")).toBeInTheDocument();
    expect(table.getByText("M-Pesa")).toBeInTheDocument();
    expect(screen.getByText("Paid to date").parentElement).toHaveTextContent("500.00");
    expect(screen.getByText("Amount due").parentElement).toHaveTextContent("700.00");
    expect(screen.getByText("Part paid")).toBeInTheDocument();
  });

  it("requests an M-Pesa STK push and settles the simulated callback", async () => {
    const checkoutRequestId = "ws_CO_test_123";
    const settledPayment: PaymentRow = {
      ...payment,
      id: "payment-mpesa-1",
      amount: "500.00",
      providerRef: "SIM1234567890",
      mpesaReceiptNumber: "SIM1234567890",
      payerPhone: "0711000001",
      checkoutRequestId,
      merchantRequestId: "merchant-test-1",
      resultCode: 0,
      resultDesc: "The service request is processed successfully.",
    };
    const settledSummary: BookingPaymentSummary = {
      ...summary,
      paidAmount: "500.00",
      amountDue: "700.00",
      paymentStatus: "PARTIALLY_PAID",
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/payments/mpesa/stkpush")) {
        return jsonResponse(200, {
          data: {
            MerchantRequestID: "merchant-test-1",
            CheckoutRequestID: checkoutRequestId,
            ResponseCode: "0",
            ResponseDescription: "Success. Request accepted for processing",
            CustomerMessage: "Success. Request accepted for processing",
          },
        });
      }
      if (path.endsWith("/payments/mpesa/simulate")) {
        return jsonResponse(200, {
          data: { duplicate: false, payment: settledPayment, booking: settledSummary },
        });
      }
      if (init?.method === "POST") {
        return jsonResponse(201, { data: { payment: settledPayment, booking: settledSummary } });
      }
      return jsonResponse(200, {
        data: [],
        meta: {
          total: 0,
          paidTotal: "0.00",
          refundedTotal: "0.00",
          booking: {
            ...summary,
            paidAmount: "0.00",
            amountDue: "1200.00",
            paymentStatus: "UNPAID",
          },
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderWithClient(<PaymentsPanel booking={booking} />);
    await screen.findByText("No payments recorded");

    await user.click(screen.getByRole("button", { name: "Request M-Pesa" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByLabelText(/M-Pesa phone/)).toHaveValue("0711000001");
    await user.clear(dialog.getByLabelText(/Amount to request/));
    await user.type(dialog.getByLabelText(/Amount to request/), "500");
    await user.click(dialog.getByRole("button", { name: "Send STK push" }));

    expect(await screen.findByText("Waiting for customer confirmation")).toBeInTheDocument();
    expect(screen.getByText(checkoutRequestId)).toBeInTheDocument();

    const stkCall = fetchMock.mock.calls.find(([input]) =>
      String(input).endsWith("/payments/mpesa/stkpush"),
    );
    const stkHeaders = new Headers(stkCall?.[1]?.headers);
    expect(stkHeaders.get("Idempotency-Key")).toBeTruthy();
    expect(JSON.parse(String(stkCall?.[1]?.body))).toEqual({
      amount: 500,
      phone: "0711000001",
    });

    await user.click(screen.getByRole("button", { name: "Simulate success" }));

    await waitFor(() => {
      const simulateCall = fetchMock.mock.calls.find(([input]) =>
        String(input).endsWith("/payments/mpesa/simulate"),
      );
      expect(simulateCall).toBeDefined();
      expect(JSON.parse(String(simulateCall?.[1]?.body))).toEqual({
        checkoutRequestId,
        outcome: "SUCCESS",
      });
    });
  });

  it("posts the recorded payment and lets the server settle the balance", async () => {
    const newPayment: PaymentRow = {
      ...payment,
      id: "payment-2",
      amount: "300.00",
      method: "CASH",
      providerRef: null,
      description: null,
      paidBy: { id: "admin-1", name: "Owner", email: "owner@partyplay.co.ke" },
    };
    const settled: BookingPaymentSummary = {
      ...summary,
      paidAmount: "800.00",
      amountDue: "400.00",
    };
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonResponse(201, { data: { payment: newPayment, booking: settled } });
      }
      return jsonResponse(200, {
        data: [payment],
        meta: { total: 1, paidTotal: "500.00", booking: summary },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderWithClient(<PaymentsPanel booking={booking} />);
    await screen.findByRole("table");

    await user.click(screen.getByRole("button", { name: "Record payment" }));
    await user.type(screen.getByLabelText(/Amount received/), "300");
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Record payment",
      }),
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/bookings/booking-1/payments",
        expect.objectContaining({ method: "POST" }),
      );
    });

    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    const body = JSON.parse(String(postCall?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ amount: 300, method: "CASH" });
    expect(typeof body.paidAt).toBe("string");

    const receipt = within(await screen.findByRole("dialog"));
    expect(receipt.getByRole("heading", { name: "Payment receipt" })).toBeInTheDocument();
    expect(receipt.getByText(/RCPT-PAYMENT2/)).toBeInTheDocument();
  });

  it("opens a printable receipt for a paid payment", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(200, {
          data: [payment],
          meta: { total: 1, paidTotal: "500.00", booking: summary },
        }),
      ),
    );
    const printMock = vi.fn();
    vi.stubGlobal("print", printMock);
    const user = userEvent.setup();

    renderWithClient(<PaymentsPanel booking={booking} />);
    const table = within(await screen.findByRole("table"));
    await user.click(table.getByRole("button", { name: /Print receipt/ }));

    const receipt = within(await screen.findByRole("dialog"));
    expect(receipt.getByRole("heading", { name: "Payment receipt" })).toBeInTheDocument();
    expect(receipt.getByText(/RCPT-PAYMENT1/)).toBeInTheDocument();
    expect(receipt.getByText("Test Customer")).toBeInTheDocument();
    expect(receipt.getByText("M-Pesa")).toBeInTheDocument();

    await user.click(receipt.getByRole("button", { name: /Print \/ save PDF/ }));
    expect(printMock).toHaveBeenCalledTimes(1);
  });

  it("records a refund against a paid payment", async () => {
    const refund: PaymentRefund = {
      id: "refund-1",
      amount: "200.00",
      reason: "Partial cancellation",
      reference: "REF-001",
      refundedAt: "2026-11-23T09:00:00.000Z",
      createdAt: "2026-11-23T09:00:00.000Z",
      refundedBy: { id: "admin-1", name: "Owner", email: "owner@partyplay.co.ke" },
    };
    const refundedPayment: PaymentRow = {
      ...payment,
      refundedAmount: "200.00",
      refundableAmount: "300.00",
      refunds: [refund],
    };
    const afterRefund: BookingPaymentSummary = {
      ...summary,
      paidAmount: "300.00",
      amountDue: "900.00",
    };
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonResponse(201, {
          data: { payment: refundedPayment, booking: afterRefund },
        });
      }
      return jsonResponse(200, {
        data: [payment],
        meta: { total: 1, paidTotal: "500.00", refundedTotal: "0.00", booking: summary },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderWithClient(<PaymentsPanel booking={booking} />);
    const table = within(await screen.findByRole("table"));
    await user.click(table.getByRole("button", { name: "Refund payment payment-1" }));

    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText(/Amount refunded/), "200");
    await user.type(dialog.getByLabelText(/Reason/), "Partial cancellation");
    await user.click(dialog.getByRole("button", { name: "Record refund" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/payments/payment-1/refunds",
        expect.objectContaining({ method: "POST" }),
      );
    });

    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    const body = JSON.parse(String(postCall?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      amount: 200,
      reason: "Partial cancellation",
      reference: null,
    });
    expect(typeof body.refundedAt).toBe("string");
  });

  it("hides delete for bookings that are no longer pending", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(200, {
          data: [payment],
          meta: { total: 1, paidTotal: "500.00", booking: summary },
        }),
      ),
    );

    renderWithClient(<PaymentsPanel booking={{ ...booking, status: "CONFIRMED" }} />);

    const table = within(await screen.findByRole("table"));
    expect(table.queryByRole("button", { name: /Delete payment/ })).not.toBeInTheDocument();
    expect(screen.getByText(/only be deleted while the booking is pending/)).toBeInTheDocument();
  });
});
